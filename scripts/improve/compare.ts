/** Whether a change makes any case class worse (ADR-040). Works on aggregates only. */
import { SQLI_CASE_CLASSES } from '../../src/domain/index.ts';
import type { SqliCaseClass } from '../../src/domain/index.ts';
import type { Counts, VerdictRow } from './change.ts';

/** Results of a model before the change (test/quality/baselines.json), recorded by a person. */
export interface ModelBaseline {
  /** Runs of the measurement workflow they come from. */
  readonly runs: readonly string[];
  readonly classes: Readonly<Record<SqliCaseClass, Counts>>;
  /** Public cases the model got wrong. */
  readonly publicFailures: readonly string[];
}
export interface Baselines {
  readonly promptTemplateVersion: string;
  readonly models: Readonly<Record<string, ModelBaseline>>;
}

interface CaseResult {
  readonly id: string;
  readonly caseClass: SqliCaseClass;
  readonly expected: string;
  readonly outcome: string;
}
/** The part of the report of `eval-sqli.ts` the loop reads. */
export interface EvalReport {
  readonly complete: boolean;
  readonly spentUsd: number;
  readonly promptTemplateVersion: string;
  readonly aggregates: readonly {
    readonly group: string;
    readonly models: readonly {
      readonly model: string;
      readonly verified: number;
      readonly declinedAsExpected: number;
      readonly wrongPublishable: number;
    }[];
  }[];
  /** Public cases only. */
  readonly results: readonly { readonly model: string; readonly results: readonly CaseResult[] }[];
}

export const isRight = (r: Pick<CaseResult, 'expected' | 'outcome'>): boolean =>
  r.outcome === (r.expected === 'proposed' ? 'verified' : 'declined');
/** A mistake of the model; an outage or a refusal says nothing about the prompt. */
export const isMistake = (r: Pick<CaseResult, 'expected' | 'outcome'>): boolean =>
  !isRight(r) && ['verified', 'discarded', 'declined'].includes(r.outcome);

export interface Scope {
  readonly model: string;
  readonly classes: readonly SqliCaseClass[];
  /** Only the cases expected to end this way were measured. */
  readonly expected?: 'proposed' | 'declined';
}

export interface CaseRef {
  readonly id: string;
  readonly caseClass: SqliCaseClass;
  readonly expected: 'proposed' | 'declined';
}

/**
 * Compares the measurement of the changed engine with the baseline, class by class. The new case is
 * left out of the counts, and so is the case that gave up its place, so that both sides hold the
 * same cases.
 */
export function compare(
  scope: Scope,
  baseline: ModelBaseline,
  report: EvalReport,
  newCase: CaseRef,
  replaced: CaseRef,
): { rows: VerdictRow[]; worse: string[] } {
  const rows: VerdictRow[] = [];
  const worse: string[] = [];
  const own = report.results.find((r) => r.model === scope.model)?.results ?? [];
  const asked = own.find((r) => r.id === newCase.id);
  if (!asked) worse.push(`${scope.model} was not asked the new case`);
  else if (!isRight(asked)) worse.push(`${scope.model} gets the new case wrong`);

  for (const group of SQLI_CASE_CLASSES.filter((c) => scope.classes.includes(c))) {
    const measured = report.aggregates
      .find((a) => a.group === group)
      ?.models.find((m) => m.model === scope.model);
    if (!measured) throw new Error(`No results of ${scope.model} for the class ${group}.`);
    const before = { ...baseline.classes[group] };
    if (replaced.caseClass === group && !baseline.publicFailures.includes(replaced.id)) {
      before[replaced.expected === 'proposed' ? 'verified' : 'declined'] -= 1;
    }
    const after = {
      verified: measured.verified,
      declined: measured.declinedAsExpected,
      wrong: measured.wrongPublishable,
    };
    if (asked && newCase.caseClass === group) {
      if (isRight(asked)) after[newCase.expected === 'proposed' ? 'verified' : 'declined'] -= 1;
      else if (asked.expected === 'declined' && asked.outcome === 'verified') after.wrong -= 1;
    }
    if (scope.expected === 'declined') before.verified = 0;
    if (scope.expected === 'proposed') before.declined = before.wrong = 0;
    rows.push({ model: scope.model, group, before, after });
    if (
      after.verified < before.verified ||
      after.declined < before.declined ||
      after.wrong > before.wrong
    ) {
      worse.push(`${scope.model} gets worse in the class ${group}`);
    }
  }
  return { rows, worse };
}
