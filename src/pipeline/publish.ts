import { access } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ARTIFACT_FILES,
  buildRunRecord,
  manifestMismatch,
  readArtifact,
  writeArtifact,
} from '../audit/index.ts';
import type { AnalysisArtifact, CandidatesArtifact } from '../audit/index.ts';
import type {
  PublicationRecord,
  Remediation,
  RemediationPublication,
  RunRecord,
} from '../domain/index.ts';
import { GitHubApiError, GitHubClient, appendStepSummary, readRunInfo } from '../github/index.ts';
import { publishRemediations } from '../publication/index.ts';
import {
  SUMMARY_MARKER,
  isVerified,
  renderComment,
  renderJobSummary,
  renderPullRequestBody,
} from '../reporting/index.ts';
import { EngineError, registerSecretsFromEnv, toErrorMessage } from '../shared/index.ts';
import { artifactDir } from './analyze.ts';
import type { PipelineContext, RunOutcome } from './context.ts';
import { ENGINE_VERSION } from './version.ts';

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
  const analysis = await readArtifact<AnalysisArtifact>(dir, ARTIFACT_FILES.analysis, 'analysis');
  const candidates = await loadCandidates(dir, analysis);
  const run = readRunInfo(ctx.env);

  const client = clientFor(ctx, analysis, run.repository);
  const remediation = await publishBranch(ctx, client, analysis, candidates);
  const publication = await publishComment(ctx, client, analysis, candidates, remediation);

  const record = buildRunRecord({
    analysis,
    ...(candidates ? { candidates } : {}),
    publication,
    finishedAt: ctx.now().toISOString(),
  });
  await writeArtifact(dir, ARTIFACT_FILES['remediation-run'], 'remediation-run', record);
  appendStepSummary(renderJobSummary(record), ctx.env);
  ctx.log.info(
    `Published: ${publication.status}${publication.reason ? ` (${publication.reason})` : ''}; remediation: ${remediation?.status ?? 'n/a'}.`,
  );
  return { mode: 'publish', status: record.errors.length > 0 ? 'failed' : 'completed' };
}

/** The `candidates` artifact, checked against its manifest (fail-closed on any mismatch). */
async function loadCandidates(
  dir: string,
  analysis: AnalysisArtifact,
): Promise<CandidatesArtifact | undefined> {
  const path = join(dir, ARTIFACT_FILES.candidates);
  if (!(await exists(path))) {
    if (analysis.hasCandidates) {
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

function clientFor(
  ctx: PipelineContext,
  analysis: AnalysisArtifact,
  repository: string,
): GitHubClient | undefined {
  if (analysis.mode === 'SKIP') return undefined;
  // Forks run with a read-only token: the job summary is their only channel (D2).
  if (analysis.pullRequest.origin === 'fork') return undefined;
  const token = ctx.env['GITHUB_TOKEN'];
  if (!token) return undefined;
  return new GitHubClient({
    token,
    repository,
    ...(ctx.env['GITHUB_API_URL'] ? { apiUrl: ctx.env['GITHUB_API_URL'] } : {}),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
}

/** Branch and pull request of the verified fixes (FULL mode only). */
async function publishBranch(
  ctx: PipelineContext,
  client: GitHubClient | undefined,
  analysis: AnalysisArtifact,
  candidates: CandidatesArtifact | undefined,
): Promise<RemediationPublication | undefined> {
  if (!client || analysis.mode !== 'FULL') return undefined;
  const verified: Remediation[] = (candidates?.remediations ?? []).filter(isVerified);
  const n = analysis.pullRequest.number;
  const findingCount = new Set(verified.flatMap((r) => r.findingIds)).size;
  const preview: RunRecord = buildRunRecord({
    analysis,
    ...(candidates ? { candidates } : {}),
    publication: { status: 'comment-updated', remediation: { status: 'created' } },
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
        'Closing this pull request: the original pull request no longer has findings the engine can fix automatically.',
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
