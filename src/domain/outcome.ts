import type { RemediatorId } from './remediation.ts';

/** One fix of a remediation pull request, as its commit describes it. */
export interface PublishedFix {
  readonly remediatorId: RemediatorId;
  readonly findingIds: readonly string[];
  readonly runId: string;
  readonly engineVersion: string;
  /** Model and prompt that wrote it; absent for deterministic fixes. */
  readonly model?: string;
  readonly promptTemplateVersion?: string;
}

/** How a remediation pull request ended (`remediation-outcome.json`, ADR-024). */
export interface RemediationOutcome {
  readonly schemaVersion: '1.0.0';
  readonly repository: string;
  readonly recordedAt: string;
  readonly run: { readonly id: string; readonly url?: string };
  readonly originalPullRequest: number;
  readonly remediationPullRequest: number;
  readonly outcome: 'merged' | 'closed';
  /**
   * What ended it: the remediation pull request itself was merged or closed, or the engine closed
   * it because the original one ended first.
   */
  readonly endedBy: 'remediation-pull-request' | 'original-pull-request';
  readonly fixes: readonly PublishedFix[];
  /** Commits a person added to the branch: the fix was not taken as it was proposed. */
  readonly foreignCommits: number;
}

/**
 * Whether a merged fix was still in place when the original pull request ended (ADR-043).
 * `reverted` needs positive proof: what the fix removed is back and what it put is gone. Any other
 * case, such as code that was changed, moved or deleted afterwards, is `undetermined`.
 */
export const FIX_STATES = ['kept', 'reverted', 'undetermined'] as const;
export type FixState = (typeof FIX_STATES)[number];

/** Why the state of a fix is not determined. */
export const FIX_STATE_REASONS = [
  /** Neither what the fix put nor what it removed is there as it was. */
  'changed',
  'file-not-found',
  /** Too large, or it does not parse. */
  'file-not-readable',
  /** The fix was no longer as the engine wrote it when its pull request was merged. */
  'changed-before-merge',
  /** The last known head is older than the merge, so it says nothing about the fix. */
  'head-before-merge',
  'fix-not-recognized',
  'limit-reached',
  'api-error',
] as const;
export type FixStateReason = (typeof FIX_STATE_REASONS)[number];

export type FixVerdict =
  | { readonly state: 'kept' | 'reverted' }
  | { readonly state: 'undetermined'; readonly reason: FixStateReason };

/** A merged fix and what became of it. */
export type MergedFixState = PublishedFix & {
  readonly remediationPullRequest: number;
  readonly state: FixState;
  readonly reason?: FixStateReason;
};

/** What became of the merged fixes of a pull request (`remediation-fix-states.json`, ADR-043). */
export interface FixStatesRecord {
  readonly schemaVersion: '1.0.0';
  readonly repository: string;
  readonly recordedAt: string;
  readonly run: { readonly id: string; readonly url?: string };
  readonly originalPullRequest: number;
  readonly originalOutcome: 'merged' | 'closed';
  /** Last commit of the original pull request, the one the fixes were looked for in. */
  readonly headSha: string;
  /** `false` when some merged fix may be missing from `fixes`: an error or a limit hid it. */
  readonly complete: boolean;
  readonly fixes: readonly MergedFixState[];
}
