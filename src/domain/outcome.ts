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
