import { ARTIFACT_FILES, writeArtifact } from '../audit/index.ts';
import { REMEDIATION_BRANCH_PREFIX, pullRequestOrigin } from '../domain/index.ts';
import type { RemediationOutcome } from '../domain/index.ts';
import {
  GitHubClient,
  appendStepSummary,
  readClosing,
  readPullRequestEvent,
  readRunInfo,
} from '../github/index.ts';
import type { GitHubClientOptions } from '../github/index.ts';
import {
  cleanupRemediation,
  closedOriginalComment,
  originalPullRequest,
  publishedFixes,
} from '../publication/index.ts';
import { EngineError, registerSecretsFromEnv, toErrorMessage } from '../shared/index.ts';
import { artifactDir } from './analyze.ts';
import type { PipelineContext, RunOutcome } from './context.ts';
import { recordFixStates } from './fix-states.ts';

/**
 * `cleanup` job (event `closed`). When the original pull request ends, closes the remediation one
 * and deletes its branch, and then records what became of the fixes merged before (ADR-043). When
 * the remediation pull request itself ends, records how (ADR-024).
 * Needs only the event payload; it runs in its own concurrency group so that analyses never
 * cancel it (docs §9.3).
 */
export async function runCleanup(ctx: PipelineContext): Promise<RunOutcome> {
  registerSecretsFromEnv(ctx.env);
  const run = readRunInfo(ctx.env);
  const pr = readPullRequestEvent(run.repository, ctx.env);
  const done: RunOutcome = { mode: 'cleanup', status: 'completed' };
  const isRemediation = pr.headRef.startsWith(REMEDIATION_BRANCH_PREFIX);
  const original = originalPullRequest(pr.headRef);
  // Nothing to clean for forks (read-only token).
  if (pullRequestOrigin(pr) === 'fork' || (isRemediation && original === undefined)) {
    ctx.log.info('Cleanup: nothing to do for this pull request.');
    return done;
  }
  const token = ctx.env['GITHUB_TOKEN'];
  if (!token) throw new EngineError('GITHUB_API_ERROR', 'No token is available for cleanup.');
  const options: GitHubClientOptions = {
    token,
    repository: run.repository,
    ...(ctx.env['GITHUB_API_URL'] ? { apiUrl: ctx.env['GITHUB_API_URL'] } : {}),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  };
  const client = new GitHubClient(options);

  const record = async (
    ended: Pick<
      RemediationOutcome,
      'originalPullRequest' | 'remediationPullRequest' | 'outcome' | 'endedBy'
    >,
  ): Promise<void> => {
    const { fixes, foreignCommits } = await publishedFixes(client, ended.remediationPullRequest);
    // A branch with the engine's prefix and none of its commits is not the engine's.
    if (fixes.length === 0) return;
    const outcome: RemediationOutcome = {
      schemaVersion: '1.0.0',
      repository: run.repository,
      recordedAt: ctx.now().toISOString(),
      run: { id: run.id, ...(run.url ? { url: run.url } : {}) },
      ...ended,
      fixes,
      foreignCommits,
    };
    await writeArtifact(
      artifactDir(ctx),
      ARTIFACT_FILES['remediation-outcome'],
      'remediation-outcome',
      outcome,
    );
    ctx.log.info(
      `Remediation pull request #${ended.remediationPullRequest}: ${ended.outcome}, ${fixes.length} fix(es).`,
    );
  };

  try {
    if (isRemediation && original !== undefined) {
      const { merged, closedByAuthor } = readClosing(ctx.env);
      if (!merged && closedByAuthor) {
        // The run in which the engine closed it already recorded why.
        ctx.log.info('Cleanup: the engine closed this pull request itself.');
        return done;
      }
      const outcome = merged ? 'merged' : 'closed';
      await record({
        originalPullRequest: original,
        remediationPullRequest: pr.number,
        outcome,
        endedBy: 'remediation-pull-request',
      });
      summary(ctx, `The fixes for #${original} in this pull request were ${outcome}.`);
      return done;
    }
    const result = await cleanupRemediation(client, pr.number, closedOriginalComment(pr.number));
    if (result.pullRequest !== undefined) {
      await record({
        originalPullRequest: pr.number,
        remediationPullRequest: result.pullRequest,
        outcome: 'closed',
        endedBy: 'original-pull-request',
      });
    }
    summary(
      ctx,
      `Cleanup for #${pr.number}: ${
        result.status === 'none'
          ? 'no remediation pull request or branch to clean up.'
          : `remediation pull request ${result.pullRequest ? `#${result.pullRequest} closed` : 'not found'}, branch ${result.code ? 'kept (it holds commits the engine did not make)' : 'deleted'}.`
      }`,
    );
    ctx.log.info(`Cleanup: ${result.status}.`);
    // Last, and never an error: the cleanup is already done and recorded.
    const states = await recordFixStates(ctx, {
      pr,
      merged: readClosing(ctx.env).merged,
      run,
      client: options,
    });
    if (states) appendStepSummary(states, ctx.env);
    return done;
  } catch (e) {
    throw e instanceof EngineError ? e : new EngineError('GITHUB_API_ERROR', toErrorMessage(e));
  }
}

const summary = (ctx: PipelineContext, text: string): void =>
  appendStepSummary(`## 🔒 Remediation Engine\n\n${text}`, ctx.env);
