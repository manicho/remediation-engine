import { isParentUpdate, projectDirOf } from '../domain/index.ts';
import type {
  DynamicCheck,
  DynamicCheckId,
  Remediation,
  VerificationResult,
} from '../domain/index.ts';
import { judge } from './static.ts';

const STAGE: Record<DynamicCheckId, string> = {
  V8: 'Install and build',
  V9: 'Typecheck',
  V10: 'Tests',
};

/** Trusted wording of a dynamic result: the untrusted job contributes only the codes. */
function summary(c: DynamicCheck): string {
  const stage = STAGE[c.checkId];
  switch (c.reasonCode) {
    case 'OK':
      return `${stage} passed on the patched code.`;
    case 'PASSED_ON_RETRY':
      return `${stage} failed once on the patched code and passed when repeated.`;
    case 'NO_BUILD_SCRIPT':
      return 'Dependencies installed; the project has no build script.';
    case 'NO_TSCONFIG':
      return 'No typecheck script, and no root tsconfig.json with files to check and TypeScript.';
    case 'NO_TEST_SCRIPT':
      return 'The project defines no test command.';
    case 'NON_ROOT_PROJECT':
      return 'Only an npm project at the repository root is built and tested.';
    case 'BASELINE_ALREADY_FAILING':
      return `${stage} fails both with and without the fixes.`;
    case 'REGRESSION':
      return `${stage} passes without the fixes and fails with them.`;
    case 'TIMEOUT':
      return `${stage} did not finish within the time budget.`;
    case 'INSTALL_FAILED':
      return 'Not run: the dependencies could not be installed.';
    default:
      return 'Dynamic verification did not produce a result.';
  }
}

const combined = (c: DynamicCheck): VerificationResult => ({
  checkId: c.checkId,
  remediationId: 'combined',
  status: c.status,
  reasonCode: c.reasonCode,
  mandatory: false,
  evidence: { summary: summary(c), durationMs: c.durationMs },
  executedIn: 'untrusted-dynamic',
});

const unavailable: readonly DynamicCheck[] = (['V8', 'V9', 'V10'] as const).map((checkId) => ({
  checkId,
  status: 'Not Run',
  reasonCode: 'DYNAMIC_VERIFICATION_NOT_AVAILABLE',
  durationMs: 0,
}));

/** V8–V10 placeholders until `verify-dynamic` has reported (or when it could not). */
export function pendingDynamicChecks(): VerificationResult[] {
  return unavailable.map(combined);
}

/** A failure that was not already there without the fixes blocks them (Rule R). */
export const blocksFixes = (c: DynamicCheck): boolean =>
  c.status === 'Failed' && c.reasonCode !== 'BASELINE_ALREADY_FAILING';

/**
 * Final verdict on the statically verified remediations given the dynamic results (Rule R):
 * a combined regression discards all of them; a minor step additionally needs V8 and V10 `Passed`.
 * With `withoutParentUpdates` the checks only passed without the updates made for another package,
 * which are the ones discarded (ADR-049).
 */
export function applyDynamicRules(
  remediations: readonly Remediation[],
  checks: readonly DynamicCheck[] = unavailable,
  withoutParentUpdates = false,
): { remediations: Remediation[]; combinedVerification: VerificationResult[] } {
  const results = checks.map(combined);
  if (checks.some(blocksFixes)) {
    return {
      remediations: remediations.map((r) =>
        r.status === 'verified'
          ? { ...r, status: 'discarded', discardCode: 'DISCARD_COMBINED_REGRESSION' }
          : r,
      ),
      combinedVerification: results,
    };
  }
  let dropped = false;
  const out = remediations.map((r): Remediation => {
    if (r.status !== 'verified') return r;
    if (withoutParentUpdates && isParentUpdate(r)) {
      return { ...r, status: 'discarded', discardCode: 'DISCARD_COMBINED_REGRESSION' };
    }
    const own: VerificationResult[] =
      r.plan.kind !== 'dependency' || r.plan.jump !== 'minor'
        ? []
        : results
            .filter((v) => v.checkId === 'V8' || v.checkId === 'V10')
            .map((v) => ({
              ...v,
              remediationId: r.id,
              mandatory: true,
              ...(projectDirOf(r.plan) === ''
                ? {}
                : { status: 'Not Run' as const, reasonCode: 'NON_ROOT_PROJECT' as const }),
            }));
    const verification = [...r.verification, ...own];
    const verdict = judge(verification);
    // Patches form a chain, so nothing after a dropped one can be published as verified.
    const code = verdict.discard ?? (dropped ? 'DISCARD_VERIFICATION_NOT_RUN' : undefined);
    if (code === undefined) return { ...r, verification };
    dropped = true;
    return { ...r, verification, status: 'discarded', discardCode: code };
  });
  const survivors = out.some((r) => r.status === 'verified');
  return {
    remediations: out,
    // What passed on the whole set says nothing certain about the reduced one.
    combinedVerification:
      dropped && survivors
        ? results.map((v) =>
            v.status === 'Passed'
              ? {
                  ...v,
                  status: 'Not Run',
                  reasonCode: 'VERIFIED_ON_DIFFERENT_SET',
                  evidence: {
                    ...v.evidence,
                    summary: 'Passed only with a fix that was then discarded.',
                  },
                }
              : v,
          )
        : results,
  };
}
