/**
 * Publication: ordered commits through the Git Data API, the stable remediation branch and the
 * remediation pull request lifecycle (create, update, close, clean up).
 *
 * Public API of the `publication` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'publication' as const;

export { applyUnifiedDiff } from './patch.ts';
export {
  cleanupRemediation,
  closedOriginalComment,
  fixCommits,
  originalPullRequest,
  publishRemediations,
  publishedFixes,
  remediationBranch,
  removeLeftovers,
} from './publisher.ts';
export type { FixCommit, Leftover, LeftoverInput, PublishInput, ScmPort } from './publisher.ts';
export {
  TRAILER_BASE_SHA,
  TRAILER_ENGINE_VERSION,
  TRAILER_FINDING_ID,
  TRAILER_MODEL,
  TRAILER_PROMPT,
  TRAILER_RUN_ID,
  commitMessageWithTrailers,
  parseTrailers,
} from './trailers.ts';
