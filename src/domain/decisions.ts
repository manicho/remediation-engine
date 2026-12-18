import type { DetectOnlyModeCode } from './modes.ts';

/** Codes of the detection-only decisions available in M1 (docs Annex A.1). */
export type DetectOnlyCode = DetectOnlyModeCode | 'DETECT_ONLY_CATEGORY';

/**
 * Policy decision for a finding. M1 only knows the detection-only abstentions; remediation actions
 * arrive with the dependency and SQL injection policies (M2, M4).
 */
export interface Decision {
  readonly findingId: string;
  readonly action: 'abstain';
  readonly code: DetectOnlyCode;
  readonly detail: string;
}
