import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OsvScannerAnalyzer } from '../analyzers/index.ts';
import {
  ARTIFACT_FILES,
  buildManifest,
  fileSha256,
  readArtifact,
  writeArtifact,
} from '../audit/index.ts';
import type { AnalysisArtifact, CandidatesArtifact } from '../audit/index.ts';
import { isDependencyRemediation, projectsOf } from '../domain/index.ts';
import type { DependencyPlan, DependencyRemediation, Remediation } from '../domain/index.ts';
import { Workspace } from '../execution/index.ts';
import { setOutput } from '../github/index.ts';
import { DependencyRemediator } from '../remediation/index.ts';
import type { ChainStep } from '../remediation/index.ts';
import { registerSecretsFromEnv } from '../shared/index.ts';
import { pendingDynamicChecks, verifyStaticRound } from '../verification/index.ts';
import { artifactDir, targetDir } from './analyze.ts';
import type { PipelineContext, RunOutcome } from './context.ts';
import { newestReleaseMs } from './dependencies.ts';
import { nodeVersionFile } from './node-version.ts';
import { loadProposals } from './proposals.ts';
import { verifySqliProposals } from './sqli.ts';
import { installTools } from './tools.ts';
import { configOf, expectedDigest } from './inputs.ts';

/**
 * How long a fix that brings another vulnerability along may still be retried with a newer version.
 * Each retry verifies the chain again, and the job has 15 minutes in all.
 */
const RETRY_WINDOW_MS = 5 * 60_000;

/**
 * `verify-static` job: checks the dependency patches built by `analyze` (V1, V2, V5, V6, V7) on a
 * clean checkout of the analyzed head, without executing any code of the pull request.
 *
 * A remediation that fails is discarded alone (P3). Later patches were built on top of it, so the
 * survivors are rebuilt and verified again until the chain is stable. One discarded for bringing a
 * new vulnerability gets a second chance with the newest version of the same jump (ADR-048).
 */
export async function runVerifyStatic(ctx: PipelineContext): Promise<RunOutcome> {
  registerSecretsFromEnv(ctx.env);
  const dir = artifactDir(ctx);
  const analysis = await readArtifact<AnalysisArtifact>(
    dir,
    ARTIFACT_FILES.analysis,
    'analysis',
    expectedDigest(ctx.env, 'analysis'),
  );
  const headSha = analysis.pullRequest.headSha;
  const initial = [...(analysis.candidates ?? [])];

  let final: Remediation[] = [];
  if (analysis.mode === 'FULL' && initial.length > 0) {
    final = await ctx.log.group('Verify (static)', () =>
      verifyChain(ctx, analysis, initial.filter(isDependencyRemediation)),
    );
  }
  const proposals = await loadProposals(ctx, dir, analysis);
  if (analysis.mode === 'FULL' && proposals) {
    const sqli = await ctx.log.group('Verify SQL injection fixes (static)', () =>
      verifySqliProposals(ctx, analysis, configOf(analysis), proposals),
    );
    final = [...final, ...sqli];
  }

  const candidates: CandidatesArtifact = {
    schemaVersion: '1.0.0',
    headSha,
    remediations: final,
    combinedVerification: pendingDynamicChecks(),
    manifest: buildManifest(final),
  };
  const path = await writeArtifact(dir, ARTIFACT_FILES.candidates, 'candidates', candidates);
  setOutput('candidates-sha256', await fileSha256(path), ctx.env);
  const survivors = final.filter((r) => r.status === 'verified');
  setOutput('verified-count', String(survivors.length), ctx.env);
  // Chosen here because nothing of the pull request has run yet, and `verify-dynamic` needs its
  // Node.js before the engine starts.
  setOutput(
    'node-version-file',
    await nodeVersionFile(targetDir(ctx), projectsOf(survivors)),
    ctx.env,
  );
  ctx.log.info(
    `Static verification: ${survivors.length} of ${final.length} remediation(s) verified.`,
  );
  return { mode: 'verify-static', status: 'completed' };
}

async function verifyChain(
  ctx: PipelineContext,
  analysis: AnalysisArtifact,
  initial: DependencyRemediation[],
): Promise<DependencyRemediation[]> {
  const installer = await installTools(ctx);
  const osvBin = await installer.install('osv-scanner');
  const osv = new OsvScannerAnalyzer({
    binaryPath: osvBin.path,
    toolVersion: osvBin.version,
    runner: ctx.runner,
  });
  const head = new Workspace(targetDir(ctx), ctx.runner);
  const tmp = ctx.env['RUNNER_TEMP'] ?? tmpdir();
  const neutralDir = join(tmp, `re-neutral-${process.pid}`);
  await mkdir(neutralDir, { recursive: true });
  const remediator = new DependencyRemediator({
    runner: ctx.runner,
    neutralDir,
    newestReleaseMs: newestReleaseMs(configOf(analysis), ctx.now()),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });

  return settleChain(ctx, analysis, initial, { head, osv, remediator, tmp });
}

/** Verifies the chain, rebuilding it without (or with a newer version of) each fix that fails. */
export async function settleChain(
  ctx: Pick<PipelineContext, 'log' | 'now' | 'runner'>,
  analysis: AnalysisArtifact,
  initial: readonly DependencyRemediation[],
  tools: {
    readonly head: Workspace;
    readonly osv: OsvScannerAnalyzer;
    readonly remediator: DependencyRemediator;
    readonly tmp: string;
  },
): Promise<DependencyRemediation[]> {
  const { head, osv, remediator, tmp } = tools;
  const headSha = analysis.pullRequest.headSha;
  const discarded: DependencyRemediation[] = [];
  const keyOf = (plan: DependencyPlan): string => `${plan.lockfilePath}|${plan.packageName}`;
  /** Fixes being retried with a newer version → the original, which is the one to report. */
  const retried = new Map<string, DependencyRemediation>();
  const start = ctx.now().getTime();
  let current = [...initial];
  /** Every fix still to be published, also those the last chain could not include. */
  let steps: ChainStep[] = initial.map((r) => ({ plan: r.plan, findingIds: r.findingIds }));
  /** Why a chain could not include a fix. */
  const leftOut = new Map<string, string>();
  for (let round = 0; round <= 2 * initial.length; round++) {
    const res = await verifyStaticRound({
      head,
      headSha,
      scratchDir: join(tmp, `re-verify-${process.pid}-${round}`),
      config: configOf(analysis),
      runner: ctx.runner,
      osv,
      findings: analysis.findings.new,
      remediations: current,
    });
    // Patches form a chain: once one fails, the later ones cannot be told apart from collateral
    // damage. Only the first failure is final; everything else is rebuilt on a clean head.
    const failed = res.remediations.find((r) => r.status === 'discarded');
    if (!failed) {
      const fixed = new Set(res.remediations.flatMap((r) => r.findingIds));
      for (const { plan, findingIds } of steps) {
        if (findingIds.every((id) => fixed.has(id))) continue;
        ctx.log.warning(
          `The fix of ${plan.packageName} was left out: ${leftOut.get(keyOf(plan)) ?? ''}`,
        );
      }
      return [...res.remediations, ...discarded];
    }
    const key = keyOf(failed.plan);
    const original = retried.get(key);
    const newer =
      !original &&
      failed.discardCode === 'DISCARD_NEW_FINDING_INTRODUCED' &&
      ctx.now().getTime() - start < RETRY_WINDOW_MS
        ? await remediator.newerPlan(head.dir, failed.plan)
        : undefined;
    if (newer) {
      retried.set(key, failed);
      steps = steps.map((s) => (keyOf(s.plan) === key ? { ...s, plan: newer } : s));
      ctx.log.info(
        `${failed.plan.packageName}@${failed.plan.to} brings a new vulnerability; trying ${newer.to}.`,
      );
    } else {
      discarded.push(original ?? failed);
      steps = steps.filter((s) => keyOf(s.plan) !== key);
    }
    if (steps.length === 0) return discarded;
    const outcomes = await remediator.buildChain(
      head,
      join(tmp, `re-rebuild-${process.pid}-${round}`),
      headSha,
      steps,
    );
    current = [];
    for (const o of outcomes) {
      const wasRetried = retried.get(keyOf(o.step.plan));
      if (o.ok) current.push(o.remediation);
      else if (wasRetried) {
        discarded.push(wasRetried);
        steps = steps.filter((s) => s !== o.step);
      }
      // Any other fix stays in `steps`: a retried one may have done its work, and may yet fail.
      else leftOut.set(keyOf(o.step.plan), o.detail);
    }
    if (current.length === 0) return discarded;
  }
  return discarded;
}
