/** Execution modes of the engine: one per job of the reusable workflow. */
export const RUN_MODES = [
  'analyze',
  'propose',
  'verify-static',
  'verify-dynamic',
  'publish',
  'cleanup',
] as const;

export type RunMode = (typeof RUN_MODES)[number];

export function isRunMode(value: string): value is RunMode {
  return (RUN_MODES as readonly string[]).includes(value);
}

/** What the engine is allowed to do with a pull request (docs §5 RF-05). */
export type ExecutionMode = 'SKIP' | 'DETECT_ONLY' | 'FULL';

export const SKIP_CODES = ['SKIP_DRAFT', 'SKIP_LABEL', 'SKIP_REMEDIATION_BRANCH'] as const;
export type SkipCode = (typeof SKIP_CODES)[number];

export const DETECT_ONLY_MODE_CODES = [
  'DETECT_ONLY_FORK',
  'DETECT_ONLY_DEPENDENCY_BOT',
  'DETECT_ONLY_CONFIG_INVALID',
] as const;
export type DetectOnlyModeCode = (typeof DETECT_ONLY_MODE_CODES)[number];

/** Why the engine runs in a mode other than FULL (absent for FULL). */
export type ModeReason = SkipCode | DetectOnlyModeCode;

export const SKIP_LABEL = 'remediation-engine:skip';
export const REMEDIATION_BRANCH_PREFIX = 'remediation-engine/';
