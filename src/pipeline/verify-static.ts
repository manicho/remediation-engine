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
import { isDependencyRemediation } from '../domain/index.ts';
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
    if (!res.failed) return [...res.remediations, ...discarded];
    // Patches form a chain: once one fails, the later ones cannot be told apart from collateral
    // damage. Only the first failure is final; everything else is rebuilt on a clean head.
    const firstFailed = res.remediations.findIndex((r) => r.status === 'discarded');
    const steps: ChainStep[] = [];
    for (const [i, r] of res.remediations.entries()) {
      if (i !== firstFailed) {
        steps.push({ plan: r.plan, findingIds: r.findingIds });
        continue;
      }
      const original = retried.get(keyOf(r.plan));
      const newer =
        !original &&
        r.discardCode === 'DISCARD_NEW_FINDING_INTRODUCED' &&
        ctx.now().getTime() - start < RETRY_WINDOW_MS
          ? await remediator.newerPlan(head.dir, r.plan)
          : undefined;
      if (newer) {
        retried.set(keyOf(r.plan), r);
        steps.push({ plan: newer, findingIds: r.findingIds });
        ctx.log.info(
          `${r.plan.packageName}@${r.plan.to} brings a new vulnerability; trying ${newer.to}.`,
        );
      } else discarded.push(original ?? r);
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
      const original = retried.get(keyOf(o.step.plan));
      if (o.ok) current.push(o.remediation);
      else if (original) discarded.push(original);
      else ctx.log.warning('A remediation could not be rebuilt after a discard and was dropped.');
    }
    if (current.length === 0) return discarded;
  }
  return discarded;
}
