/**
 * Verification checks V1–V7 (static), V8–V10 (dynamic), policy P3 and Rule R.
 *
 * Public API of the `verification` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'verification' as const;

export {
  checkScope,
  hashResults,
  lockProblems,
  parseDiffFiles,
  result as verificationResult,
} from './checks.ts';
export { judge, verifyStaticRound } from './static.ts';
export { quoteUntrusted, verifyDynamic } from './dynamic.ts';
export type { DynamicVerificationInput } from './dynamic.ts';
export { applyDynamicRules, pendingDynamicChecks } from './rules.ts';
export type { StaticVerificationInput } from './static.ts';
