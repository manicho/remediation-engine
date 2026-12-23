/**
 * SCM adapter: event context, REST client, pull requests and comments.
 *
 * Public API of the `github` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'github' as const;

export {
  appendStepSummary,
  parsePullRequestEvent,
  readClosing,
  readPullRequestEvent,
  readRunInfo,
  setOutput,
} from './actions.ts';
export type { RunInfo } from './actions.ts';
export { GitHubApiError, GitHubClient, RequestLimitError } from './client.ts';
export type {
  CommentInfo,
  CommitDetails,
  ComparedCommit,
  FileText,
  GitHubClientOptions,
  MergedPullRequest,
  PullRequestState,
  RemediationPullRequest,
  RequestLimits,
} from './client.ts';
