/**
 * A recorded failure, reduced to facts the loop may use (ADR-040). Records of real pull requests
 * describe code of other people, so nothing free-form gets through: each field is a value of a
 * closed list or matches a narrow pattern, and paths, names, snippets, patches and rationales are
 * never read.
 */
import { SQLI_CASE_CLASSES } from '../../src/domain/index.ts';
import type {
  Remediation,
  RemediationOutcome,
  RunRecord,
  SqliCaseClass,
  SqlDriver,
} from '../../src/domain/index.ts';
import type { ExtendedCase } from '../../test/quality/case-format.ts';

export const FAILURE_SOURCES = ['measurement', 'discard', 'closed-pull-request'] as const;
export const FAILURE_OUTCOMES = ['wrong-fix', 'discarded', 'closed'] as const;

export interface Failure {
  readonly source: (typeof FAILURE_SOURCES)[number];
  /** GitHub Actions run that recorded it. */
  readonly run: string;
  readonly model: string;
  readonly driver: SqlDriver;
  readonly language: 'javascript' | 'typescript';
  readonly caseClass: SqliCaseClass;
  readonly outcome: (typeof FAILURE_OUTCOMES)[number];
  /** What the model should have done, when it is known. */
  readonly expected?: 'proposed' | 'declined';
  /** Checks that failed, as `V4 PLACEHOLDER_MISMATCH`. */
  readonly checks: readonly string[];
  /** A public case of the quality set, written for this project: its code may be used. */
  readonly publicCaseId?: string;
}

/** A failure seen in a measurement round (test/quality/known-failures.json). */
export interface KnownFailure {
  readonly id: string;
  readonly run: string;
  readonly model: string;
  readonly caseId: string;
  readonly outcome: 'wrong-fix' | 'discarded';
  readonly checks: readonly string[];
}

const PATTERNS: Record<string, RegExp> = {
  run: /^[0-9]{1,20}$/,
  model: /^claude-[a-z]+(-[0-9]{1,2}){1,2}$/,
  publicCaseId: /^[a-z0-9-]{1,60}$/,
};
const LISTS: Record<string, readonly string[]> = {
  source: FAILURE_SOURCES,
  driver: ['pg', 'mysql2'],
  language: ['javascript', 'typescript'],
  caseClass: SQLI_CASE_CLASSES,
  outcome: FAILURE_OUTCOMES,
  expected: ['proposed', 'declined'],
};
const OPTIONAL = new Set(['expected', 'publicCaseId']);

/** Fails unless every field is one of the known ones and holds a value it may hold. */
export function assertFailure(value: unknown): Failure {
  const v = value as Record<string, unknown>;
  const known = new Set([...Object.keys(PATTERNS), ...Object.keys(LISTS), 'checks']);
  for (const key of Object.keys(v)) {
    if (!known.has(key)) throw new Error('The failure holds an unknown field.');
  }
  for (const key of known) {
    if (v[key] === undefined && OPTIONAL.has(key)) continue;
    if (key === 'checks') {
      const checks = v[key];
      if (
        !Array.isArray(checks) ||
        checks.length > 7 ||
        !checks.every((c) => typeof c === 'string' && /^V[1-9]0? [A-Z_]{2,40}$/.test(c))
      ) {
        throw new Error('The failed checks are not a list of check and reason codes.');
      }
      continue;
    }
    const text = v[key];
    const ok =
      typeof text === 'string' && (LISTS[key]?.includes(text) ?? PATTERNS[key]?.test(text));
    // The value is not quoted: it may come from code of other people.
    if (!ok) throw new Error(`The field "${key}" of the failure is not valid.`);
  }
  return value as Failure;
}

export function fromKnownFailure(
  known: KnownFailure,
  source: ExtendedCase,
  caseClass: SqliCaseClass,
): Failure {
  return assertFailure({
    source: 'measurement',
    run: known.run,
    model: known.model,
    driver: source.driver,
    language: source.file === 'case.ts' ? 'typescript' : 'javascript',
    caseClass,
    outcome: known.outcome,
    expected: source.expected,
    checks: known.checks,
    publicCaseId: source.id,
  });
}

function fromRemediation(
  r: Remediation,
  run: string,
  source: 'discard' | 'closed-pull-request',
): Failure | undefined {
  if (r.plan.kind !== 'sqli' || !r.agent?.caseClass) return undefined;
  return assertFailure({
    source,
    run,
    model: r.agent.model,
    driver: r.plan.driver,
    language: /\.(ts|tsx|mts|cts)$/i.test(r.plan.filePath) ? 'typescript' : 'javascript',
    caseClass: r.agent.caseClass,
    outcome: source === 'discard' ? 'discarded' : 'closed',
    checks: r.verification
      .filter((v) => v.status === 'Failed')
      .map((v) => `${v.checkId} ${v.reasonCode}`),
  });
}

/** The SQL injection fixes the verification discarded in one run. */
export function discardsOf(record: Pick<RunRecord, 'remediations'>, run: string): Failure[] {
  return record.remediations
    .filter((r) => r.status === 'discarded')
    .flatMap((r) => fromRemediation(r, run, 'discard') ?? []);
}

/**
 * The SQL injection fixes of a pull request a person closed without merging. Closing the original
 * pull request says nothing about its fixes, so that does not count. `recordOf` reads the record of
 * the run that made each fix.
 */
export function rejectionsOf(
  outcome: Pick<RemediationOutcome, 'outcome' | 'endedBy' | 'fixes'>,
  recordOf: (runId: string) => Pick<RunRecord, 'remediations'>,
): Failure[] {
  if (outcome.outcome !== 'closed' || outcome.endedBy !== 'remediation-pull-request') return [];
  return outcome.fixes
    .filter((f) => f.remediatorId === 'sqli-parameterize')
    .flatMap((f) =>
      recordOf(f.runId)
        .remediations.filter((r) => r.findingIds.some((id) => f.findingIds.includes(id)))
        .flatMap((r) => fromRemediation(r, f.runId, 'closed-pull-request') ?? []),
    );
}
