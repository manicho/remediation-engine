import { ARTIFACT_FILES, buildRunRecord, readArtifact, writeArtifact } from '../audit/index.ts';
import type { AnalysisArtifact } from '../audit/index.ts';
import type { PublicationRecord, RunRecord } from '../domain/index.ts';
import { GitHubApiError, GitHubClient, appendStepSummary, readRunInfo } from '../github/index.ts';
import { SUMMARY_MARKER, renderComment, renderJobSummary } from '../reporting/index.ts';
import { EngineError, registerSecretsFromEnv, toErrorMessage } from '../shared/index.ts';
import { artifactDir } from './analyze.ts';
import type { PipelineContext, RunOutcome } from './context.ts';

/**
 * `publish` job (M1): reports the analysis. Writes the job summary and `remediation-run.json`
 * and keeps a single sticky comment on the pull request. It creates no branch and no second PR.
 */
export async function runPublish(ctx: PipelineContext): Promise<RunOutcome> {
  registerSecretsFromEnv(ctx.env);
  const dir = artifactDir(ctx);
  const analysis = await readArtifact<AnalysisArtifact>(dir, ARTIFACT_FILES.analysis, 'analysis');
  const run = readRunInfo(ctx.env);
  const publication = await publishComment(ctx, analysis, run.repository);

  const record = buildRunRecord({
    analysis,
    publication,
    finishedAt: ctx.now().toISOString(),
  });
  await writeArtifact(dir, ARTIFACT_FILES['remediation-run'], 'remediation-run', record);
  appendStepSummary(renderJobSummary(record), ctx.env);
  ctx.log.info(
    `Published: ${publication.status}${publication.reason ? ` (${publication.reason})` : ''}.`,
  );
  return { mode: 'publish', status: record.errors.length > 0 ? 'failed' : 'completed' };
}

async function publishComment(
  ctx: PipelineContext,
  analysis: AnalysisArtifact,
  repository: string,
): Promise<PublicationRecord> {
  if (analysis.mode === 'SKIP') return { status: 'skipped', reason: analysis.modeReason ?? 'SKIP' };
  // Forks run with a read-only token: the job summary is their only channel (D2).
  if (analysis.pullRequest.origin === 'fork') {
    return { status: 'summary-only', reason: 'fork: the token is read-only' };
  }
  const token = ctx.env['GITHUB_TOKEN'];
  if (!token) return { status: 'summary-only', reason: 'no token available' };

  const preview = previewRecord(analysis);
  const client = new GitHubClient({
    token,
    repository,
    ...(ctx.env['GITHUB_API_URL'] ? { apiUrl: ctx.env['GITHUB_API_URL'] } : {}),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
  try {
    const result = await client.upsertStickyComment(
      analysis.pullRequest.number,
      SUMMARY_MARKER,
      renderComment(preview),
    );
    return { status: result.created ? 'comment-created' : 'comment-updated', commentId: result.id };
  } catch (e) {
    if (e instanceof GitHubApiError && (e.status === 403 || e.status === 404)) {
      ctx.log.warning(
        `Could not write the pull request comment (HTTP ${e.status}); using the job summary only.`,
      );
      return { status: 'summary-only', reason: `comment not permitted (HTTP ${e.status})` };
    }
    throw e instanceof EngineError ? e : new EngineError('GITHUB_API_ERROR', toErrorMessage(e));
  }
}

/** The comment is rendered from the same record shape the final run record has (V11). */
function previewRecord(analysis: AnalysisArtifact): RunRecord {
  return buildRunRecord({
    analysis,
    publication: { status: 'comment-updated' },
    finishedAt: analysis.run.finishedAt,
  });
}
