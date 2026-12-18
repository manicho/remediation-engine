import { REMEDIATION_BRANCH_PREFIX, pullRequestOrigin } from '../domain/index.ts';
import {
  GitHubClient,
  appendStepSummary,
  readPullRequestEvent,
  readRunInfo,
} from '../github/index.ts';
import { cleanupRemediation } from '../publication/index.ts';
import { EngineError, registerSecretsFromEnv, toErrorMessage } from '../shared/index.ts';
import type { PipelineContext, RunOutcome } from './context.ts';

/**
 * `cleanup` job (event `closed`): closes the remediation pull request and deletes its branch.
 * Needs only the event payload; it runs in its own concurrency group so that analyses never
 * cancel it (docs §9.3).
 */
export async function runCleanup(ctx: PipelineContext): Promise<RunOutcome> {
  registerSecretsFromEnv(ctx.env);
  const run = readRunInfo(ctx.env);
  const pr = readPullRequestEvent(run.repository, ctx.env);
  // Nothing to clean for forks (read-only token) or for the remediation pull request itself.
  if (pullRequestOrigin(pr) === 'fork' || pr.headRef.startsWith(REMEDIATION_BRANCH_PREFIX)) {
    ctx.log.info('Cleanup: nothing to do for this pull request.');
    return { mode: 'cleanup', status: 'completed' };
  }
  const token = ctx.env['GITHUB_TOKEN'];
  if (!token) throw new EngineError('GITHUB_API_ERROR', 'No token is available for cleanup.');
  const client = new GitHubClient({
    token,
    repository: run.repository,
    ...(ctx.env['GITHUB_API_URL'] ? { apiUrl: ctx.env['GITHUB_API_URL'] } : {}),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
  try {
    const result = await cleanupRemediation(
      client,
      pr.number,
      `Closing this pull request because #${pr.number} was closed.`,
    );
    appendStepSummary(
      `## 🔒 Remediation Engine\n\nCleanup for #${pr.number}: ${
        result.status === 'none'
          ? 'no remediation pull request or branch to clean up.'
          : `remediation pull request ${result.pullRequest ? `#${result.pullRequest} closed` : 'not found'}, branch ${result.code ? 'kept (it holds commits the engine did not make)' : 'deleted'}.`
      }`,
      ctx.env,
    );
    ctx.log.info(`Cleanup: ${result.status}.`);
    return { mode: 'cleanup', status: 'completed' };
  } catch (e) {
    throw e instanceof EngineError ? e : new EngineError('GITHUB_API_ERROR', toErrorMessage(e));
  }
}
