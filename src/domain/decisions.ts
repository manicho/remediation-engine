import type {
  AbstentionCode,
  DetectOnlyCode,
  RemediationPlan,
  RemediatorId,
} from './remediation.ts';

export interface AbstainDecision {
  readonly findingId: string;
  readonly action: 'abstain';
  readonly code: DetectOnlyCode | AbstentionCode;
  readonly detail: string;
}

export interface RemediateDecision {
  readonly findingId: string;
  readonly action: 'remediate';
  readonly remediatorId: RemediatorId;
  readonly plan: RemediationPlan;
}

/** Policy decision for a finding (docs §13.5). */
export type Decision = AbstainDecision | RemediateDecision;
