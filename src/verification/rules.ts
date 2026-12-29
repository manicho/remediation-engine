import { isParentUpdate, projectDirOf, projectsOf } from '../domain/index.ts';
import type {
  DynamicCheck,
  DynamicCheckId,
  ProjectChecks,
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
      return 'No typecheck script, and no tsconfig.json with files to check and TypeScript.';
    case 'NO_TEST_SCRIPT':
      return 'The project defines no test command.';
    case 'NO_NPM_PROJECT':
      return 'There is no package-lock.json in the directory of the change or above it.';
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

const combined = (c: DynamicCheck, projectDir = ''): VerificationResult => ({
  checkId: c.checkId,
  remediationId: 'combined',
  ...(projectDir === '' ? {} : { projectDir }),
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
  return unavailable.map((c) => combined(c));
}

/** A failure that was not already there without the fixes blocks them (Rule R). */
export const blocksFixes = (c: DynamicCheck): boolean =>
  c.status === 'Failed' && c.reasonCode !== 'BASELINE_ALREADY_FAILING';

interface Judged {
  readonly remediations: Remediation[];
  readonly combinedVerification: VerificationResult[];
}

/**
 * Final verdict on the statically verified remediations given the dynamic results of their
 * projects, which come in the order of `projectsOf`. Every project is judged on its own: the
 * patches of two projects never touch the same file, so the chain still applies without those of
 * one of them (ADR-050).
 */
export function applyDynamicRules(
  remediations: readonly Remediation[],
  projects: readonly ProjectChecks[] = [],
): Judged {
  const verified = remediations.filter((r) => r.status === 'verified');
  const judged = projectsOf(verified).map((dir, i) =>
    judgeProject(
      verified.filter((r) => projectDirOf(r.plan) === dir),
      dir,
      projects[i] ?? { checks: unavailable },
    ),
  );
  const byId = new Map(judged.flatMap((j) => j.remediations.map((r) => [r.id, r])));
  return {
    remediations: remediations.map((r) => byId.get(r.id) ?? r),
    combinedVerification: judged.flatMap((j) => j.combinedVerification),
  };
}

/**
 * Rule R for the verified fixes of one project: a regression discards all of them; a minor step
 * additionally needs V8 and V10 `Passed`. With `withoutParentUpdates` the checks only passed
 * without the updates made for another package, which are the ones discarded (ADR-049).
 */
function judgeProject(
  remediations: readonly Remediation[],
  projectDir: string,
  { checks, withoutParentUpdates }: ProjectChecks,
): Judged {
  const results = checks.map((c) => combined(c, projectDir));
  if (checks.some(blocksFixes)) {
    return {
      remediations: remediations.map((r) => ({
        ...r,
        status: 'discarded',
        discardCode: 'DISCARD_COMBINED_REGRESSION',
      })),
      combinedVerification: results,
    };
  }
  let dropped = false;
  const out = remediations.map((r): Remediation => {
    if (withoutParentUpdates && isParentUpdate(r)) {
      return { ...r, status: 'discarded', discardCode: 'DISCARD_COMBINED_REGRESSION' };
    }
    const own: VerificationResult[] =
      r.plan.kind !== 'dependency' || r.plan.jump !== 'minor'
        ? []
        : results
            .filter((v) => v.checkId === 'V8' || v.checkId === 'V10')
            .map((v) => ({ ...v, remediationId: r.id, mandatory: true }));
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
