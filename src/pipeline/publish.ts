import { access } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ARTIFACT_FILES,
  billableMinutes,
  buildRunRecord,
  manifestMismatch,
  readArtifact,
  writeArtifact,
} from '../audit/index.ts';
import type {
  AnalysisArtifact,
  CandidatesArtifact,
  DynamicResultsArtifact,
} from '../audit/index.ts';
import { projectsOf } from '../domain/index.ts';
import type {
  ProviderUsage,
  PublicationRecord,
  Remediation,
  RemediationPublication,
  RunRecord,
} from '../domain/index.ts';
import { GitHubApiError, GitHubClient, appendStepSummary, readRunInfo } from '../github/index.ts';
import type { GitHubClientOptions } from '../github/index.ts';
import { publishRemediations } from '../publication/index.ts';
import {
  SUMMARY_MARKER,
  isVerified,
  renderComment,
  renderJobSummary,
  renderPullRequestBody,
} from '../reporting/index.ts';
import { applyDynamicRules } from '../verification/index.ts';
import { EngineError, registerSecretsFromEnv, toErrorMessage } from '../shared/index.ts';
import { artifactDir } from './analyze.ts';
import { getInput } from './context.ts';
import type { PipelineContext, RunOutcome } from './context.ts';
import { expectedDigest } from './inputs.ts';
import { loadProposals, totalUsage, withProposals } from './proposals.ts';
import { cleanLeftovers } from './leftovers.ts';
import { ENGINE_VERSION } from './version.ts';

/** Fails closed: the fixes are never published under an identity the configuration did not ask for. */
const APP_UNAVAILABLE: RemediationPublication = {
  status: 'blocked',
  code: 'PUBLISH_APP_UNAVAILABLE',
  detail: 'Check the app-id and app-private-key secrets and that the App is installed here.',
};

/** What every record of this run carries besides the artifacts. */
interface RecordFacts {
  readonly agentUsage: ProviderUsage;
  readonly actionsMinutesByJob: Record<string, number>;
  readonly nodeVersion: string | undefined;
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/**
 * `publish` job: applies the final rules to the verified remediations, publishes them as the
 * remediation branch and pull request, keeps the single sticky comment and writes the job summary
 * and `remediation-run.json`. It executes no code of the pull request.
 */
export async function runPublish(ctx: PipelineContext): Promise<RunOutcome> {
  registerSecretsFromEnv(ctx.env);
  const dir = artifactDir(ctx);
  const analysis = await readArtifact<AnalysisArtifact>(
    dir,
    ARTIFACT_FILES.analysis,
    'analysis',
    expectedDigest(ctx.env, 'analysis'),
  );
  const proposals = await loadProposals(ctx, dir, analysis);
  const agentUsage = totalUsage(proposals);
  const decided = withProposals(analysis, proposals);
  const { candidates, dynamicMs, nodeVersion } = await finalCandidates(
    ctx,
    analysis,
    await loadCandidates(ctx, dir, analysis),
  );
  const actionsMinutesByJob = minutesByJob(ctx.env, dynamicMs);
  const run = readRunInfo(ctx.env);

  const options = clientOptions(ctx, analysis, run.repository);
  const client = options && new GitHubClient(options);
  // App mode (ADR-025): the App opens the pull request with the fixes, so that its checks run
  // without approval. The comment never depends on the App, and can thus report its failures.
  const appOptions = clientOptions(ctx, analysis, run.repository, 'RE_APP_TOKEN');
  const publisher =
    analysis.effectiveConfig?.publish.identity === 'github-app'
      ? appOptions && new GitHubClient(appOptions)
      : client;
  const facts: RecordFacts = { agentUsage, actionsMinutesByJob, nodeVersion };
  const remediation =
    client && !publisher && candidates?.remediations.some(isVerified)
      ? APP_UNAVAILABLE
      : await publishBranch(ctx, publisher ?? client, decided, candidates, facts);
  const publication = await publishComment(ctx, client, decided, candidates, remediation, facts);

  const record = buildRunRecord({
    analysis: decided,
    agentUsage,
    ...(candidates ? { candidates } : {}),
    publication,
    actionsMinutesByJob,
    ...(nodeVersion ? { nodeVersion } : {}),
    finishedAt: ctx.now().toISOString(),
  });
  await writeArtifact(dir, ARTIFACT_FILES['remediation-run'], 'remediation-run', record);
  appendStepSummary(renderJobSummary(record), ctx.env);
  ctx.log.info(
    `Published: ${publication.status}${publication.reason ? ` (${publication.reason})` : ''}; remediation: ${remediation?.status ?? 'n/a'}.`,
  );
  if (options && analysis.mode === 'FULL') {
    await cleanLeftovers(ctx, options, analysis.pullRequest.number, run.id);
  }
  return { mode: 'publish', status: record.errors.length > 0 ? 'failed' : 'completed' };
}

/** The `candidates` artifact, checked against its manifest (fail-closed on any mismatch). */
async function loadCandidates(
  ctx: PipelineContext,
  dir: string,
  analysis: AnalysisArtifact,
): Promise<CandidatesArtifact | undefined> {
  const path = join(dir, ARTIFACT_FILES.candidates);
  if (!(await exists(path))) {
    if (analysis.hasCandidates || analysis.hasSqliCandidates) {
      throw new EngineError(
        'ARTIFACT_SCHEMA_INVALID',
        'The analysis has candidates but the verification artifact is missing.',
      );
    }
    return undefined;
  }
  const candidates = await readArtifact<CandidatesArtifact>(
    dir,
    ARTIFACT_FILES.candidates,
    'candidates',
    expectedDigest(ctx.env, 'candidates'),
  );
  const mismatch = manifestMismatch(candidates);
  if (mismatch || candidates.headSha !== analysis.pullRequest.headSha) {
    throw new EngineError(
      'ARTIFACT_SCHEMA_INVALID',
      mismatch ?? 'The verification artifact belongs to a different revision.',
    );
  }
  return candidates;
}

/**
 * Applies Rule R to the statically verified remediations. `dynamic-results` comes from the job
 * that ran the pull request's code: it is read from its own directory, holds only codes, and can
 * at worst withhold a fix or claim a pass a person still reviews (threat T4). Missing results
 * (the job failed or did not run) leave V8–V10 `Not Run`.
 */
async function finalCandidates(
  ctx: PipelineContext,
  analysis: AnalysisArtifact,
  candidates: CandidatesArtifact | undefined,
): Promise<{
  candidates: CandidatesArtifact | undefined;
  dynamicMs?: number;
  nodeVersion?: string;
}> {
  const verified = candidates?.remediations.filter((r) => r.status === 'verified') ?? [];
  if (analysis.mode !== 'FULL' || !candidates || verified.length === 0) return { candidates };
  const dir = getInput(ctx.env, 'dynamic-dir');
  let results: DynamicResultsArtifact | undefined;
  if (dir && (await exists(join(dir, ARTIFACT_FILES['dynamic-results'])))) {
    results = await readArtifact<DynamicResultsArtifact>(
      dir,
      ARTIFACT_FILES['dynamic-results'],
      'dynamic-results',
    );
    if (
      results.headSha !== candidates.headSha ||
      results.combinedPatchSha256 !== candidates.manifest.combinedPatchSha256 ||
      results.projects.length !== projectsOf(verified).length
    ) {
      throw new EngineError(
        'ARTIFACT_SCHEMA_INVALID',
        'The dynamic results belong to a different revision or set of patches.',
      );
    }
  }
  return {
    candidates: {
      ...candidates,
      ...applyDynamicRules(candidates.remediations, results?.projects),
    },
    ...(results
      ? {
          dynamicMs: results.projects
            .flatMap((p) => p.checks)
            .reduce((ms, c) => ms + c.durationMs, 0),
        }
      : {}),
    ...(results?.nodeVersion ? { nodeVersion: results.nodeVersion } : {}),
  };
}

/**
 * Estimated minutes of each job that ran, from the time the engine took in it. GitHub's own count
 * needs a permission the workflow does not ask for.
 */
function minutesByJob(env: NodeJS.ProcessEnv, dynamicMs?: number): Record<string, number> {
  const reported = {
    analyze: env['RE_ANALYZE_MS'],
    propose: env['RE_PROPOSE_MS'],
    'verify-static': env['RE_VERIFY_STATIC_MS'],
    'verify-dynamic': dynamicMs,
    publish: 1,
  };
  return Object.fromEntries(
    Object.entries(reported)
      .filter(([, ms]) => Number(ms) > 0)
      .map(([job, ms]) => [job, billableMinutes(Number(ms))]),
  );
}

const recordFacts = ({ agentUsage, actionsMinutesByJob, nodeVersion }: RecordFacts) => ({
  agentUsage,
  actionsMinutesByJob,
  ...(nodeVersion ? { nodeVersion } : {}),
});

function clientOptions(
  ctx: PipelineContext,
  analysis: AnalysisArtifact,
  repository: string,
  tokenName: 'GITHUB_TOKEN' | 'RE_APP_TOKEN' = 'GITHUB_TOKEN',
): GitHubClientOptions | undefined {
  if (analysis.mode === 'SKIP') return undefined;
  // Forks run with a read-only token: the job summary is their only channel (D2).
  if (analysis.pullRequest.origin === 'fork') return undefined;
  const token = ctx.env[tokenName];
  if (!token) return undefined;
  return {
    token,
    repository,
    ...(ctx.env['GITHUB_API_URL'] ? { apiUrl: ctx.env['GITHUB_API_URL'] } : {}),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  };
}

/** Branch and pull request of the verified fixes (FULL mode only). */
async function publishBranch(
  ctx: PipelineContext,
  client: GitHubClient | undefined,
  analysis: AnalysisArtifact,
  candidates: CandidatesArtifact | undefined,
  facts: RecordFacts,
): Promise<RemediationPublication | undefined> {
  if (!client || analysis.mode !== 'FULL') return undefined;
  const verified: Remediation[] = (candidates?.remediations ?? []).filter(isVerified);
  const n = analysis.pullRequest.number;
  const findingCount = new Set(verified.flatMap((r) => r.findingIds)).size;
  const preview: RunRecord = buildRunRecord({
    analysis,
    ...(candidates ? { candidates } : {}),
    publication: { status: 'comment-updated', remediation: { status: 'created' } },
    ...recordFacts(facts),
    finishedAt: analysis.run.finishedAt,
  });
  try {
    return await publishRemediations({
      scm: client,
      prNumber: n,
      headSha: analysis.pullRequest.headSha,
      headRef: analysis.pullRequest.headRef,
      remediations: verified,
      runId: analysis.run.id,
      engineVersion: ENGINE_VERSION,
      title: `fix(security): remediate ${findingCount} finding${findingCount === 1 ? '' : 's'} from #${n}`,
      body: verified.length > 0 ? renderPullRequestBody(preview, n) : '',
      closingComment:
        'Closing this pull request: there is no verified fix left to propose for the original pull request.',
    });
  } catch (e) {
    throw e instanceof EngineError ? e : new EngineError('GITHUB_API_ERROR', toErrorMessage(e));
  }
}

async function publishComment(
  ctx: PipelineContext,
  client: GitHubClient | undefined,
  analysis: AnalysisArtifact,
  candidates: CandidatesArtifact | undefined,
  remediation: RemediationPublication | undefined,
  facts: RecordFacts,
): Promise<PublicationRecord> {
  const extra = remediation ? { remediation } : {};
  if (analysis.mode === 'SKIP') {
    return { status: 'skipped', reason: analysis.modeReason ?? 'SKIP', ...extra };
  }
  if (analysis.pullRequest.origin === 'fork') {
    return { status: 'summary-only', reason: 'fork: the token is read-only' };
  }
  if (!client) return { status: 'summary-only', reason: 'no token available', ...extra };

  const preview = buildRunRecord({
    analysis,
    ...(candidates ? { candidates } : {}),
    publication: { status: 'comment-updated', ...extra },
    ...recordFacts(facts),
    finishedAt: analysis.run.finishedAt,
  });
  try {
    const result = await client.upsertStickyComment(
      analysis.pullRequest.number,
      SUMMARY_MARKER,
      renderComment(preview),
    );
    return {
      status: result.created ? 'comment-created' : 'comment-updated',
      commentId: result.id,
      ...extra,
    };
  } catch (e) {
    if (e instanceof GitHubApiError && (e.status === 403 || e.status === 404)) {
      ctx.log.warning(
        `Could not write the pull request comment (HTTP ${e.status}); using the job summary only.`,
      );
      return {
        status: 'summary-only',
        reason: `comment not permitted (HTTP ${e.status})`,
        ...extra,
      };
    }
    throw e instanceof EngineError ? e : new EngineError('GITHUB_API_ERROR', toErrorMessage(e));
  }
}
