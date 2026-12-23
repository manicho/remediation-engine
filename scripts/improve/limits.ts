/**
 * Limits of the supervised improvement loop (ADR-040). They live here, out of the files the loop may
 * change, and nothing in the workflow can raise them: its inputs can only ask for less.
 *
 * This file and `change.ts` import nothing but Node: `open-pr.ts` uses them in the job that can
 * write, where no dependency is installed.
 */
export const LIMITS = {
  /**
   * Most the measurement of one round may spend. With the agent it stays under the 2 USD of D3, and
   * leaves room for the last request of each, which starts under the limit and may end over it.
   */
  measureUsd: 1.75,
  /** Most the agent may spend, trying its cases included, and the answers it may give. */
  agentUsd: 0.2,
  agentAnswers: 5,
  /** Times the new case is asked, before and after the change. */
  newCaseRepeats: 3,
  /** Failures out of `newCaseRepeats` that show the failure is real, not chance. */
  mustReproduce: 2,
  maxCaseChars: 3000,
} as const;

/** The only files the loop may change. `dist/index.js` is the build of the first one. */
export const LEARNED_RULES_PATH = 'src/domain/learned-rules.json';
export const LEARNED_CASES_PATH = 'test/quality/sqli-learned.cases';
export const BUNDLE_PATH = 'dist/index.js';
export const WRITABLE_PATHS = [LEARNED_RULES_PATH, LEARNED_CASES_PATH, BUNDLE_PATH] as const;
export type WritablePath = (typeof WRITABLE_PATHS)[number];
