import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GitleaksAnalyzer,
  LOCKFILE_DELTA_ANALYZER_ID,
  OpengrepAnalyzer,
  OsvScannerAnalyzer,
  computeLockfileDelta,
} from '../analyzers/index.ts';
import type { AnalyzerInput, AnalyzerRunResult, LockfileDelta } from '../analyzers/index.ts';
import { ARTIFACT_FILES, buildRunRecord, fileSha256, writeArtifact } from '../audit/index.ts';
import type { AnalysisArtifact } from '../audit/index.ts';
import { CONFIG_PATH, loadConfig } from '../config/index.ts';
import { computeDelta, packageKey, summarizePreexisting } from '../delta/index.ts';
import type {
  AnalyzerRunSummary,
  Decision,
  DependencyFacts,
  EffectiveConfig,
  Finding,
  Remediation,
  RevisionRef,
  RunError,
  SqliContext,
  SqliFacts,
} from '../domain/index.ts';
import { enclosingProject, isDependencyLocation, pullRequestOrigin } from '../domain/index.ts';
import { Workspace } from '../execution/index.ts';
import {
  appendStepSummary,
  readPullRequestEvent,
  readRunInfo,
  setOutput,
} from '../github/index.ts';
import type { ModeDecision } from '../policy/index.ts';
import { allowsParentUpdate, decideExecutionMode, decideFindings } from '../policy/index.ts';
import { DependencyRemediator, assessSqli } from '../remediation/index.ts';
import type { ChainStep } from '../remediation/index.ts';
import { renderJobSummary } from '../reporting/index.ts';
import {
  EngineError,
  hasSecretLiteral,
  registerSecretsFromEnv,
  toErrorMessage,
} from '../shared/index.ts';
import { getInput } from './context.ts';
import {
  applyChainOutcomes,
  chainWith,
  groupSteps,
  judgeLanded,
  newestReleaseMs,
  pinnedPackages,
  withParentUpdates,
} from './dependencies.ts';
import { installTools } from './tools.ts';
import type { PipelineContext, RunOutcome } from './context.ts';
import { isExcluded } from './paths.ts';
import { ENGINE_VERSION } from './version.ts';

/** Raw tool output is evidence, but only while small (docs §25.4). */
const MAX_RAW_BYTES = 512 * 1024;

const summarize = (r: AnalyzerRunResult, side: 'head' | 'merge-base'): AnalyzerRunSummary => ({
  id: r.analyzerId,
  version: r.toolVersion,
  status: r.status,
  durationMs: r.durationMs,
  note: r.note ? `${side}: ${r.note}` : side,
});

export function artifactDir(ctx: PipelineContext): string {
  return (
    getInput(ctx.env, 'artifact-dir') ??
    join(ctx.env['RUNNER_TEMP'] ?? tmpdir(), 'remediation-engine')
  );
}

export function targetDir(ctx: PipelineContext): string {
  return getInput(ctx.env, 'target-dir') ?? ctx.env['GITHUB_WORKSPACE'] ?? process.cwd();
}

/**
 * `analyze` job: decides the mode, runs the analyzers on the merge-base and the head, computes the
 * delta and writes the `analysis` artifact. Reads the PR as data only; executes none of its code.
 */
export async function runAnalyze(ctx: PipelineContext): Promise<RunOutcome> {
  const startedAt = ctx.now().toISOString();
  registerSecretsFromEnv(ctx.env);
  const run = readRunInfo(ctx.env);
  const pr = readPullRequestEvent(run.repository, ctx.env);
  const dir = targetDir(ctx);
  const outDir = artifactDir(ctx);
  const ws = new Workspace(dir, ctx.runner);

  const head = (
    await ctx.runner.run({
      command: 'git',
      args: ['rev-parse', 'HEAD'],
      cwd: dir,
      timeoutMs: 30_000,
    })
  ).stdout.trim();
  if (head !== pr.headSha) {
    throw new EngineError(
      'INTERNAL_ERROR',
      `The checkout is at ${head.slice(0, 7)} but the pull request head is ${pr.headSha.slice(0, 7)}; check out the head SHA.`,
    );
  }

  // Configuration always comes from the base SHA, never from the pull request (D16).
  const configText = await ws.showFile(pr.baseSha, CONFIG_PATH);
  const visibility = ctx.env['RE_REPOSITORY_PRIVATE'];
  const loaded = loadConfig(
    configText,
    pr.baseSha,
    visibility === undefined ? {} : { repositoryIsPrivate: visibility === 'true' },
  );
  const config = loaded.config;
  const modeDecision = decideExecutionMode({
    pullRequest: pr,
    dependencyBotAuthors: config.bots.dependencyUpdateAuthors,
    configValid: loaded.status.status !== 'invalid',
  });
  ctx.log.info(
    `Execution mode: ${modeDecision.mode}${modeDecision.reason ? ` (${modeDecision.reason})` : ''}`,
  );

  const errors: RunError[] = [];
  const analyzers: AnalyzerRunSummary[] = [];
  const newFindings: Finding[] = [];
  const preexistingFindings: Finding[] = [];
  let mergeBaseSha: string | undefined;
  let lockfileVersions = new Map<string, number>();

  if (modeDecision.mode !== 'SKIP') {
    try {
      mergeBaseSha = await ws.mergeBase(pr.baseSha, pr.headSha);
    } catch (e) {
      throw new EngineError(
        'INTERNAL_ERROR',
        `Cannot compute the merge-base (is the checkout shallow? use fetch-depth: 0): ${toErrorMessage(e)}`,
      );
    }
    const result = await ctx.log.group('Analyze', () =>
      analyzeRevisions(ctx, ws, config, pr.headSha, mergeBaseSha as string),
    );
    analyzers.push(...result.analyzers);
    errors.push(...result.errors);
    newFindings.push(...result.new);
    preexistingFindings.push(...result.preexisting);
    lockfileVersions = result.lockfileVersions;
    await writeEvidence(outDir, result.raw);
  }

  // Policy P1 and the dependency patches (docs §9.2 steps 8-9). Only FULL mode remediates.
  let decisions: Decision[] = [];
  let candidates: Remediation[] = [];
  let sqliContexts: SqliContext[] = [];
  if (modeDecision.mode !== 'SKIP') {
    const planned = await ctx.log.group('Plan remediations', () =>
      planRemediations(
        ctx,
        ws,
        config,
        pr.headSha,
        modeDecision,
        newFindings,
        lockfileVersions,
        dir,
      ),
    );
    decisions = planned.decisions;
    candidates = planned.candidates;
    sqliContexts = planned.sqliContexts;
    errors.push(...planned.errors);
  }

  const analysis: AnalysisArtifact = {
    schemaVersion: '1.0.0',
    engine: {
      version: ENGINE_VERSION,
      ...(ctx.env['RE_ENGINE_COMMIT'] ? { commit: ctx.env['RE_ENGINE_COMMIT'] } : {}),
    },
    run: {
      id: run.id,
      attempt: run.attempt,
      ...(run.url ? { url: run.url } : {}),
      startedAt,
      finishedAt: ctx.now().toISOString(),
    },
    repository: run.repository,
    pullRequest: {
      number: pr.number,
      headRef: pr.headRef,
      headSha: pr.headSha,
      baseRef: pr.baseRef,
      baseSha: pr.baseSha,
      ...(mergeBaseSha ? { mergeBaseSha } : {}),
      author: pr.author,
      origin: pullRequestOrigin(pr),
    },
    mode: modeDecision.mode,
    ...(modeDecision.reason ? { modeReason: modeDecision.reason } : {}),
    config: {
      status: loaded.status.status,
      sourceSha: loaded.status.sourceSha,
      effectiveHash: loaded.effectiveHash,
      ...(loaded.status.errors.length > 0 ? { errors: [...loaded.status.errors] } : {}),
    },
    analyzers,
    findings: { new: newFindings, preexistingSummary: summarizePreexisting(preexistingFindings) },
    decisions,
    hasCandidates: candidates.length > 0,
    hasSqliCandidates: sqliContexts.length > 0,
    candidates,
    sqliContexts,
    effectiveConfig: config,
    errors,
  };
  const analysisPath = await writeArtifact(outDir, ARTIFACT_FILES.analysis, 'analysis', analysis);
  setOutput('analysis-sha256', await fileSha256(analysisPath), ctx.env);
  setOutput('mode', analysis.mode, ctx.env);
  setOutput('identity', config.publish.identity, ctx.env);
  setOutput('has-candidates', String(candidates.length > 0), ctx.env);
  setOutput('has-sqli-candidates', String(sqliContexts.length > 0), ctx.env);
  setOutput('artifact-dir', outDir, ctx.env);
  setOutput('retention-days', String(config.evidence.artifactRetentionDays), ctx.env);
  if (analysis.mode === 'SKIP') {
    // Nothing to publish: `analyze` is the only job that reports a skipped run (S11).
    const record = buildRunRecord({
      analysis,
      publication: { status: 'skipped', reason: analysis.modeReason ?? 'SKIP' },
      actionsMinutesByJob: { analyze: 1 },
      finishedAt: ctx.now().toISOString(),
    });
    await writeArtifact(outDir, ARTIFACT_FILES['remediation-run'], 'remediation-run', record);
    appendStepSummary(renderJobSummary(record), ctx.env);
  }
  ctx.log.info(
    `Analysis complete: ${newFindings.length} new, ${preexistingFindings.length} pre-existing findings.`,
  );
  // Analyzer failures are reported (and fail the job) by `publish`, after the partial report.
  return { mode: 'analyze', status: 'completed' };
}

interface AnalysisResult {
  lockfileVersions: Map<string, number>;
  analyzers: AnalyzerRunSummary[];
  errors: RunError[];
  new: Finding[];
  preexisting: Finding[];
  raw: Map<string, string>;
}

async function analyzeRevisions(
  ctx: PipelineContext,
  ws: Workspace,
  config: EffectiveConfig,
  headSha: string,
  mergeBaseSha: string,
): Promise<AnalysisResult> {
  const installer = await installTools(ctx);
  const [opengrepBin, osvBin, gitleaksBin] = await Promise.all([
    installer.install('opengrep'),
    installer.install('osv-scanner'),
    installer.install('gitleaks'),
  ]);

  // The merge-base lives in a detached worktree next to, not inside, the checkout.
  const baseDir = join(ctx.env['RUNNER_TEMP'] ?? tmpdir(), `re-merge-base-${process.pid}`);
  await rm(baseDir, { recursive: true, force: true });
  const baseWs = await ws.addWorktree(baseDir, mergeBaseSha);

  const headRev: RevisionRef = { sha: headSha, role: 'head' };
  const baseRev: RevisionRef = { sha: mergeBaseSha, role: 'merge-base' };
  const headInput: AnalyzerInput = { workspaceDir: ws.dir, revision: headRev, config };
  const baseInput: AnalyzerInput = { workspaceDir: baseWs.dir, revision: baseRev, config };

  const opengrep = new OpengrepAnalyzer({
    binaryPath: opengrepBin.path,
    toolVersion: opengrepBin.version,
    rulesDir: join(ctx.engineRoot, 'rules', 'javascript-typescript'),
    runner: ctx.runner,
  });
  const osv = new OsvScannerAnalyzer({
    binaryPath: osvBin.path,
    toolVersion: osvBin.version,
    runner: ctx.runner,
  });
  const gitleaks = new GitleaksAnalyzer({
    binaryPath: gitleaksBin.path,
    toolVersion: gitleaksBin.version,
    runner: ctx.runner,
  });

  // Lockfiles and their delta (directness, dependency paths, what the PR added or changed).
  const lockPaths = async (w: Workspace): Promise<string[]> =>
    (await w.listFiles('package-lock.json', '*/package-lock.json')).filter(
      (p) => !isExcluded(p, config.paths.exclude),
    );
  const [headLocks, baseLocks] = await Promise.all([lockPaths(ws), lockPaths(baseWs)]);
  const deltas = new Map<string, LockfileDelta>();
  const changed = new Set<string>();
  for (const path of headLocks) {
    const headContent = await readFile(join(ws.dir, path), 'utf8');
    const baseContent = baseLocks.includes(path)
      ? await readFile(join(baseWs.dir, path), 'utf8')
      : null;
    try {
      const d = computeLockfileDelta(path, baseContent, headContent);
      deltas.set(path, d);
      for (const pkg of d.changed.values()) changed.add(packageKey(path, pkg.name, pkg.version));
    } catch (e) {
      ctx.log.warning(`Could not parse ${path}: ${toErrorMessage(e)}`);
    }
  }

  const errors: RunError[] = [];
  const analyzers: AnalyzerRunSummary[] = [
    {
      id: LOCKFILE_DELTA_ANALYZER_ID,
      version: ENGINE_VERSION,
      status: 'completed',
      durationMs: 0,
      note: `${deltas.size} lockfile(s)`,
    },
  ];
  const raw = new Map<string, string>();
  const fail = (r: AnalyzerRunResult, side: string): void => {
    errors.push({
      code: 'ANALYZER_FAILED',
      stage: 'analyze',
      message: `${r.analyzerId} (${side}) ${r.status}${r.note ? `: ${r.note}` : ''}`,
    });
  };
  const keepRaw = (name: string, r: AnalyzerRunResult): void => {
    if (r.rawOutput !== undefined && Buffer.byteLength(r.rawOutput) <= MAX_RAW_BYTES)
      raw.set(name, r.rawOutput);
  };

  const newFindings: Finding[] = [];
  const preexisting: Finding[] = [];

  // --- code (Opengrep): the base is only analyzed when the head has findings to classify.
  const ogHead = await opengrep.analyze(headInput);
  analyzers.push(summarize(ogHead, 'head'));
  if (ogHead.status !== 'completed') fail(ogHead, 'head');
  else {
    keepRaw('opengrep-head.sarif.json', ogHead);
    let ogBase: AnalyzerRunResult | undefined;
    if (ogHead.findings.length > 0) {
      ogBase = await opengrep.analyze(baseInput);
      analyzers.push(summarize(ogBase, 'merge-base'));
    }
    if (ogBase && ogBase.status !== 'completed') fail(ogBase, 'merge-base');
    else {
      const d = computeDelta(ogBase?.findings ?? [], ogHead.findings);
      newFindings.push(...d.new);
      preexisting.push(...d.preexisting);
    }
  }

  // --- dependencies (OSV-Scanner + lockfile delta)
  const osvHead = await osv.analyze(headInput, headLocks, deltas);
  analyzers.push(summarize(osvHead, 'head'));
  if (osvHead.status !== 'completed') fail(osvHead, 'head');
  else {
    keepRaw('osv-head.json', osvHead);
    const baseLockfiles = baseLocks;
    let osvBase: AnalyzerRunResult | undefined;
    if (osvHead.findings.length > 0 && baseLockfiles.length > 0) {
      osvBase = await osv.analyze(baseInput, baseLockfiles, new Map());
      analyzers.push(summarize(osvBase, 'merge-base'));
    }
    if (osvBase && osvBase.status !== 'completed') fail(osvBase, 'merge-base');
    else {
      const d = computeDelta(osvBase?.findings ?? [], osvHead.findings, {
        changedPackages: changed,
      });
      newFindings.push(...d.new);
      preexisting.push(...d.preexisting);
    }
  }

  // --- secrets: gitleaks over the commits the pull request adds.
  if (config.detection.secrets) {
    const gl = await gitleaks.analyze({
      ...headInput,
      commitRange: { from: mergeBaseSha, to: headSha },
    } as AnalyzerInput);
    analyzers.push(summarize(gl, 'head'));
    if (gl.status !== 'completed') fail(gl, 'head');
    else newFindings.push(...gl.findings);
  }

  await ws.removeWorktree(baseWs.dir).catch(() => undefined);
  newFindings.sort((a, b) => a.id.localeCompare(b.id));
  const lockfileVersions = new Map([...deltas].map(([p, d]) => [p, d.lockfileVersion]));
  return { lockfileVersions, analyzers, errors, new: newFindings, preexisting, raw };
}

async function writeEvidence(dir: string, raw: ReadonlyMap<string, string>): Promise<void> {
  if (raw.size === 0) return;
  const evidence = join(dir, 'evidence');
  await mkdir(evidence, { recursive: true });
  for (const [name, content] of raw) await writeFile(join(evidence, name), content, 'utf8');
}

interface PlannedRemediations {
  decisions: Decision[];
  candidates: Remediation[];
  sqliContexts: SqliContext[];
  errors: RunError[];
}

/**
 * Decides every new finding and, in FULL mode, builds the dependency patches and prepares the SQL
 * injection contexts for the ones the policy accepts. A finding whose patch cannot be built
 * abstains with the reason.
 */
async function planRemediations(
  ctx: PipelineContext,
  ws: Workspace,
  config: EffectiveConfig,
  headSha: string,
  mode: ModeDecision,
  findings: readonly Finding[],
  lockfileVersions: ReadonlyMap<string, number>,
  checkoutDir: string,
): Promise<PlannedRemediations> {
  const deps = findings.filter((f) => f.category === 'security.dependency.vulnerable');
  const sqli = findings.filter((f) => f.category === 'security.sqli');
  if (mode.mode !== 'FULL' || deps.length + sqli.length === 0) {
    return {
      decisions: decideFindings(findings, mode),
      candidates: [],
      sqliContexts: [],
      errors: [],
    };
  }
  const tmp = ctx.env['RUNNER_TEMP'] ?? tmpdir();
  const neutralDir = join(tmp, `re-neutral-${process.pid}`);
  await mkdir(neutralDir, { recursive: true });
  const remediator = new DependencyRemediator({
    runner: ctx.runner,
    neutralDir,
    newestReleaseMs: newestReleaseMs(config, ctx.now()),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
  const facts = new Map<string, DependencyFacts>();
  for (const f of deps) {
    if (!isDependencyLocation(f.location)) continue;
    facts.set(
      f.id,
      await remediator.assess(f, {
        checkoutDir,
        lockfileVersion: lockfileVersions.get(f.location.lockfilePath) ?? 3,
      }),
    );
  }
  const prepared = await assessSqliFindings(ctx, ws, config, headSha, sqli, findings);
  const decided = decideFindings(findings, mode, {
    config,
    dependencyFacts: facts,
    sqliFacts: prepared.facts,
    nowMs: ctx.now().getTime(),
  });
  const sqliContexts = decided.flatMap((d) => {
    if (d.action !== 'remediate' || d.remediatorId !== 'sqli-parameterize') return [];
    const context = prepared.contexts.get(d.findingId);
    return context ? [context] : [];
  });
  if (sqli.length > 0) {
    ctx.log.info(
      `SQL injection: ${sqliContexts.length} context(s) for the agent, ${sqli.length - sqliContexts.length} abstained.`,
    );
  }
  const build = async (chain: readonly ChainStep[]) => {
    const scratch = join(tmp, `re-chain-${process.pid}`);
    await rm(scratch, { recursive: true, force: true });
    return chain.length === 0 ? [] : remediator.buildChain(ws, scratch, headSha, chain);
  };
  const { kept, rebuild } = judgeLanded(await build(groupSteps(decided)), facts, config);
  let outcomes =
    rebuild.length === 0 ? kept : [...(await build(rebuild)), ...kept.filter((o) => !o.ok)];
  const pinned = pinnedPackages(applyChainOutcomes(decided, outcomes).decisions, facts);
  if (pinned.length > 0) {
    const updates = await remediator.parentUpdates(
      ws,
      join(tmp, `re-parents-${process.pid}`),
      headSha,
      outcomes.flatMap((o) => (o.ok ? [o.remediation] : [])),
      pinned,
      (plan, about) => {
        const own = facts.get(about.findingIds[0] ?? '');
        return own !== undefined && allowsParentUpdate(own, config, plan);
      },
    );
    for (const { plan } of updates) {
      ctx.log.info(`${plan.packageName}@${plan.to} gets rid of ${plan.updatedFor ?? ''}.`);
    }
    if (updates.length > 0) {
      outcomes = withParentUpdates(outcomes, await build(chainWith(outcomes, updates)));
    }
  }
  const applied = applyChainOutcomes(decided, outcomes);
  if (outcomes.length === 0) return { ...applied, sqliContexts, errors: [] };
  ctx.log.info(
    `Dependency remediations: ${applied.candidates.length} patch(es) built, ${outcomes.length - applied.candidates.length} abstained.`,
  );
  return { ...applied, sqliContexts, errors: [] };
}

/**
 * AST extraction and pre-checks for the SQL injection findings, ending with a secret scan of
 * exactly what would be sent: a context holding a secret never leaves the runner (docs §8.2).
 */
async function assessSqliFindings(
  ctx: PipelineContext,
  ws: Workspace,
  config: EffectiveConfig,
  headSha: string,
  sqli: readonly Finding[],
  all: readonly Finding[],
): Promise<{ facts: Map<string, SqliFacts>; contexts: Map<string, SqliContext> }> {
  const facts = new Map<string, SqliFacts>();
  const contexts = new Map<string, SqliContext>();
  if (sqli.length === 0) return { facts, contexts };
  const lockfiles = await ws.listFiles('package-lock.json', '*/package-lock.json');
  const gitleaksBin = await (await installTools(ctx)).install('gitleaks');
  const gitleaks = new GitleaksAnalyzer({
    binaryPath: gitleaksBin.path,
    toolVersion: gitleaksBin.version,
    runner: ctx.runner,
  });
  for (const f of sqli) {
    if (!('filePath' in f.location)) continue;
    const { filePath } = f.location;
    const abstain = (code: 'ABSTAIN_EXCLUDED_PATH' | 'ABSTAIN_SECRET_IN_CONTEXT', detail: string) =>
      facts.set(f.id, { ok: false, code, detail });
    if (isExcluded(filePath, config.paths.exclude)) {
      abstain('ABSTAIN_EXCLUDED_PATH', 'The file is excluded by the configuration.');
      continue;
    }
    const content = await ws.showFile(headSha, filePath);
    const assessed = assessSqli(f, content ?? '', config.codeRemediation.sqli.maxChangedLines);
    if (!('context' in assessed)) {
      facts.set(f.id, assessed.facts);
      continue;
    }
    const { region, fileContext } = assessed.context.request;
    const reported = all.some(
      (o) =>
        o.category === 'security.secret' &&
        'filePath' in o.location &&
        o.location.filePath === filePath &&
        o.location.startLine <= region.endLine &&
        o.location.endLine >= region.startLine,
    );
    // gitleaks skips values holding a common word; the engine's own check has no word list
    // (ADR-031). Either one is enough to keep the code on the runner.
    const sent = [...fileContext.imports, region.code].join('\n');
    const found =
      reported || hasSecretLiteral(filePath, sent) || (await gitleaks.containsSecret(sent));
    if (found !== false) {
      abstain(
        'ABSTAIN_SECRET_IN_CONTEXT',
        found === null
          ? 'The code could not be scanned for secrets, so it is not sent to the model.'
          : 'The code around the query holds a possible secret, so it is not sent to the model.',
      );
      continue;
    }
    const projectDir = enclosingProject(filePath, lockfiles);
    facts.set(f.id, {
      ok: true,
      plan: { ...assessed.facts.plan, ...(projectDir === '' ? {} : { projectDir }) },
    });
    contexts.set(f.id, assessed.context);
  }
  return { facts, contexts };
}
