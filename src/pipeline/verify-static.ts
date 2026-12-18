import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { OsvScannerAnalyzer } from '../analyzers/index.ts';
import { ARTIFACT_FILES, buildManifest, readArtifact, writeArtifact } from '../audit/index.ts';
import type { AnalysisArtifact, CandidatesArtifact } from '../audit/index.ts';
import type { EffectiveConfig, Remediation } from '../domain/index.ts';
import { ToolInstaller, Workspace, currentPlatform, parseToolsLock } from '../execution/index.ts';
import { setOutput } from '../github/index.ts';
import { DependencyRemediator } from '../remediation/index.ts';
import {
  EngineError,
  registerSecretsFromEnv,
  sha256Hex,
  stableStringify,
} from '../shared/index.ts';
import { pendingDynamicChecks, verifyStaticRound } from '../verification/index.ts';
import { artifactDir, targetDir } from './analyze.ts';
import type { PipelineContext, RunOutcome } from './context.ts';

/**
 * `verify-static` job: checks the dependency patches built by `analyze` (V1, V2, V5, V6, V7) on a
 * clean checkout of the analyzed head, without executing any code of the pull request.
 *
 * A remediation that fails is discarded alone (P3). Later patches were built on top of it, so the
 * survivors are rebuilt and verified again until the chain is stable.
 */
export async function runVerifyStatic(ctx: PipelineContext): Promise<RunOutcome> {
  registerSecretsFromEnv(ctx.env);
  const dir = artifactDir(ctx);
  const analysis = await readArtifact<AnalysisArtifact>(dir, ARTIFACT_FILES.analysis, 'analysis');
  const headSha = analysis.pullRequest.headSha;
  const initial = [...(analysis.candidates ?? [])];

  let final: Remediation[] = [];
  if (analysis.mode === 'FULL' && initial.length > 0) {
    final = await ctx.log.group('Verify (static)', () => verifyChain(ctx, analysis, initial));
  }

  const candidates: CandidatesArtifact = {
    schemaVersion: '1.0.0',
    headSha,
    remediations: final,
    combinedVerification: pendingDynamicChecks(),
    manifest: buildManifest(final),
  };
  await writeArtifact(dir, ARTIFACT_FILES.candidates, 'candidates', candidates);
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
  initial: Remediation[],
): Promise<Remediation[]> {
  const headSha = analysis.pullRequest.headSha;
  const lock = parseToolsLock(
    await readFile(join(ctx.engineRoot, 'tools', 'tools.lock.json'), 'utf8'),
  );
  const installer = new ToolInstaller({
    lock,
    cacheDir: ctx.env['RE_TOOLS_DIR'] ?? join(homedir(), '.cache', 'remediation-engine', 'tools'),
    platform: currentPlatform(),
    runner: ctx.runner,
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
  const osvBin = await installer.install('osv-scanner');
  const osv = new OsvScannerAnalyzer({
    binaryPath: osvBin.path,
    toolVersion: osvBin.version,
    runner: ctx.runner,
  });
  const head = new Workspace(targetDir(ctx), ctx.runner);
  const tmp = ctx.env['RUNNER_TEMP'] ?? tmpdir();
  const neutralDir = join(tmp, `re-neutral-${process.pid}`);
  const remediator = new DependencyRemediator({
    runner: ctx.runner,
    neutralDir,
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });

  const discarded: Remediation[] = [];
  let current = initial;
  for (let round = 0; round <= initial.length; round++) {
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
    const [culprit] = res.remediations.splice(firstFailed, 1);
    if (culprit) discarded.push(culprit);
    if (res.remediations.length === 0) return discarded;
    const steps = res.remediations.map((r) => ({ plan: r.plan, findingIds: r.findingIds }));
    const outcomes = await remediator.buildChain(
      head,
      join(tmp, `re-rebuild-${process.pid}-${round}`),
      headSha,
      steps,
    );
    current = outcomes.flatMap((o) => (o.ok ? [o.remediation] : []));
    if (current.length < outcomes.length) {
      ctx.log.warning('A remediation could not be rebuilt after a discard and was dropped.');
    }
    if (current.length === 0) return discarded;
  }
  return discarded;
}

/** The configuration travels in the analysis artifact; it must still match the recorded hash. */
function configOf(analysis: AnalysisArtifact): EffectiveConfig {
  const config = analysis.effectiveConfig;
  if (!config || `sha256:${sha256Hex(stableStringify(config))}` !== analysis.config.effectiveHash) {
    throw new EngineError(
      'ARTIFACT_SCHEMA_INVALID',
      'The configuration in the analysis does not match its recorded hash.',
    );
  }
  return config;
}
