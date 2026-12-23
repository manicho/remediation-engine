import type { Escalation, SqliCaseClass } from './agent.ts';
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
  /** Model that was asked and gave no fix (ADR-024). */
  readonly agent?: {
    readonly model: string;
    readonly promptTemplateVersion: string;
    readonly caseClass?: SqliCaseClass;
    readonly escalations?: readonly Escalation[];
  };
}

export interface RemediateDecision {
  readonly findingId: string;
  readonly action: 'remediate';
  readonly remediatorId: RemediatorId;
  readonly plan: RemediationPlan;
}

/** Policy decision for a finding (docs §13.5). */
export type Decision = AbstainDecision | RemediateDecision;
