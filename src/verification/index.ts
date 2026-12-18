/**
 * Verification checks V1–V7 (static) and the policy P3 verdict. Dynamic checks arrive in M3.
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
export { judge, pendingDynamicChecks, verifyStaticRound } from './static.ts';
export type { StaticVerificationInput } from './static.ts';
