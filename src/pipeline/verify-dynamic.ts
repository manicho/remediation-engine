import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ARTIFACT_FILES, manifestMismatch, readArtifact, writeArtifact } from '../audit/index.ts';
import type {
  AnalysisArtifact,
  CandidatesArtifact,
  DynamicResultsArtifact,
} from '../audit/index.ts';
import { projectsOf } from '../domain/index.ts';
import { Workspace } from '../execution/index.ts';
import { EngineError, registerSecretsFromEnv } from '../shared/index.ts';
import { projectLabel, projectNodeVersion, verifyDynamic } from '../verification/index.ts';
import { artifactDir, targetDir } from './analyze.ts';
import type { PipelineContext, RunOutcome } from './context.ts';
import { configOf, expectedDigest } from './inputs.ts';

/**
 * `verify-dynamic` job: installs, builds, typechecks and tests the verified patches of every
 * project that has any (V8–V10). The
 * only job that executes code of the pull request: it holds no secret and no write permission, and
 * its sole output is `dynamic-results` (statuses, never patches).
 */
export async function runVerifyDynamic(ctx: PipelineContext): Promise<RunOutcome> {
  registerSecretsFromEnv(ctx.env);
  const dir = artifactDir(ctx);
  const analysis = await readArtifact<AnalysisArtifact>(
    dir,
    ARTIFACT_FILES.analysis,
    'analysis',
    expectedDigest(ctx.env, 'analysis'),
  );
  const candidates = await readArtifact<CandidatesArtifact>(
    dir,
    ARTIFACT_FILES.candidates,
    'candidates',
    expectedDigest(ctx.env, 'candidates'),
  );
  const headSha = analysis.pullRequest.headSha;
  const mismatch = manifestMismatch(candidates);
  if (mismatch || candidates.headSha !== headSha) {
    throw new EngineError(
      'ARTIFACT_SCHEMA_INVALID',
      mismatch ?? 'The verification artifact belongs to a different revision.',
    );
  }
  const verified = candidates.remediations.filter((r) => r.status === 'verified');
  if (analysis.mode !== 'FULL' || verified.length === 0) {
    return { mode: 'verify-dynamic', status: 'noop' };
  }
  const config = configOf(analysis);
  const scratchDir = await mkdtemp(join(ctx.env['RUNNER_TEMP'] ?? tmpdir(), 're-dynamic-'));
  const nodeVersion = await projectNodeVersion(ctx.runner, targetDir(ctx));
  ctx.log.info(`Node.js: ${nodeVersion ?? 'unknown'}.`);
  const projects = await ctx.log.group('Verify (dynamic)', () =>
    verifyDynamic({
      head: new Workspace(targetDir(ctx), ctx.runner),
      headSha,
      scratchDir,
      config,
      runner: ctx.runner,
      remediations: verified,
      log: (line) => ctx.log.info(line),
    }),
  );
  const results: DynamicResultsArtifact = {
    schemaVersion: '1.0.0',
    headSha,
    combinedPatchSha256: candidates.manifest.combinedPatchSha256,
    ...(nodeVersion ? { nodeVersion } : {}),
    projects,
  };
  await writeArtifact(dir, ARTIFACT_FILES['dynamic-results'], 'dynamic-results', results);
  for (const [i, dir] of projectsOf(verified).entries()) {
    const checks = projects[i]?.checks ?? [];
    ctx.log.info(
      `Dynamic verification (${projectLabel(dir)}): ${checks.map((c) => `${c.checkId} ${c.status} (${c.reasonCode})`).join(', ')}.`,
    );
  }
  return { mode: 'verify-dynamic', status: 'completed' };
}
