import { GitHubClient, appendStepSummary } from '../github/index.ts';
import type { GitHubClientOptions } from '../github/index.ts';
import { removeLeftovers } from '../publication/index.ts';
import type { Leftover } from '../publication/index.ts';
import { toErrorMessage } from '../shared/index.ts';
import type { PipelineContext } from './context.ts';

/** Bounds of the removal: it shares the job with the publication and must not delay it. */
export const LEFTOVER_LIMITS = {
  /** The cleanup of a pull request takes at most 5 minutes once it starts. */
  graceMinutes: 10,
  lookups: 30,
  requests: 150,
  milliseconds: 30_000,
} as const;

/**
 * Removes what closed pull requests left behind because GitHub never started their cleanup
 * (ADR-044). Last step of `publish`, and never an error: this run has already done its own work.
 */
export async function cleanLeftovers(
  ctx: PipelineContext,
  options: GitHubClientOptions,
  currentPr: number,
  runId: string,
): Promise<void> {
  try {
    const client = new GitHubClient({
      ...options,
      limits: {
        maxRequests: LEFTOVER_LIMITS.requests,
        signal: AbortSignal.timeout(LEFTOVER_LIMITS.milliseconds),
      },
    });
    const removed = await removeLeftovers({
      scm: client,
      currentPr,
      closedBefore: new Date(ctx.now().getTime() - LEFTOVER_LIMITS.graceMinutes * 60_000),
      maxLookups: LEFTOVER_LIMITS.lookups,
      start: Number(runId) || 0,
      onError: (branch, message) =>
        ctx.log.warning(`Leftovers: ${branch} was not cleaned up: ${message}`),
    });
    if (removed.length === 0) return;
    const text = `Removed what earlier pull requests left behind when they were closed: ${removed.map(describe).join('; ')}.`;
    ctx.log.info(text);
    appendStepSummary(`\n${text}`, ctx.env);
  } catch (e) {
    ctx.log.warning(`Leftovers were not looked for: ${toErrorMessage(e)}`);
  }
}

const describe = (l: Leftover): string =>
  `#${l.originalPullRequest} (${[
    ...(l.pullRequest ? [`remediation pull request #${l.pullRequest} closed`] : []),
    l.branchDeleted ? 'branch deleted' : 'branch kept by the repository',
  ].join(', ')})`;
