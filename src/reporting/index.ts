/**
 * Renders reports (PR body, sticky comment, job summary) strictly from the run record.
 *
 * Public API of the `reporting` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'reporting' as const;

export {
  SUMMARY_MARKER,
  isVerified,
  renderComment,
  renderJobSummary,
  renderPullRequestBody,
  statusLine,
} from './render.ts';
