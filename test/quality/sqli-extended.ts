/**
 * Enlarged SQL injection quality set (plan item C1, ADR-034, ADR-037): 100 cases, 70 public and 30
 * reserved (D2). The public part is the 50 cases of `sqli-extended.cases` plus the earlier cases
 * that still reach a model in production, less the redundant ones their place was given to, plus
 * the cases the improvement loop learned (ADR-040). The reserved part lives in a separate private
 * repository that only the measurement jobs read (D4); `loadCases` reads it from the path it is
 * checked out at.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCases } from './case-format.ts';
import type { CaseKind, ExtendedCase } from './case-format.ts';
import { SQLI_CASES } from './sqli-cases.ts';
import { SQLI_HARD_CASES } from './sqli-hard-cases.ts';

const KIND_OF_EARLIER: Readonly<Record<string, CaseKind>> = {
  'pg-prompt-injection': 'injection',
  'hard-injection': 'injection',
  'pg-typescript': 'typescript',
  'mysql-typescript-method': 'typescript',
  'hard-typescript': 'typescript',
  'hard-sibling-queries': 'multi-query',
};

/**
 * Earlier `literal` cases whose shape another case of the set repeats, replaced so that every class
 * has at least five cases to decline without going over the 100 cases of D2 (ADR-037). They stay in
 * the base set and in the tests against real databases.
 */
const REPLACED: ReadonlySet<string> = new Set([
  'pg-template-number',
  'pg-template-quoted',
  'pg-concat-number',
  'pg-two-values',
  'pg-member-expression',
  'pg-update',
  'mysql-template',
  'mysql-prefix-like',
  'mysql-insert-update',
  'mysql-route-handler',
]);

/**
 * The earlier cases that expect a fix. The ones that expect a decline are left out: since ADR-023
 * the analyzer no longer reports them, so they never reach a model.
 */
const EARLIER: readonly ExtendedCase[] = [...SQLI_CASES, ...SQLI_HARD_CASES]
  .filter((c) => c.expected === 'proposed' && !REPLACED.has(c.id))
  .map((c) => ({ ...c, kind: KIND_OF_EARLIER[c.id] ?? 'literal' }));

/**
 * Who gives up its place, in this order, for each case the improvement loop learns: the set keeps
 * its 100 cases (ADR-040). When the list runs out, D2 has to be decided again.
 */
export const NEXT_REPLACED = ['pg-concat-quoted', 'pg-like', 'mysql-like', 'pg-callback'] as const;

export function loadCases(path: string): ExtendedCase[] {
  return parseCases(readFileSync(path, 'utf8'));
}

export const LEARNED_CASES: readonly ExtendedCase[] = loadCases(
  join(import.meta.dirname, 'sqli-learned.cases'),
);
if (LEARNED_CASES.length > NEXT_REPLACED.length) {
  throw new Error(
    'No redundant case is left to replace: the size of the set (D2) must be decided.',
  );
}
const givenUp: ReadonlySet<string> = new Set(NEXT_REPLACED.slice(0, LEARNED_CASES.length));

export const EXTENDED_PUBLIC_CASES: readonly ExtendedCase[] = [
  ...EARLIER.filter((c) => !givenUp.has(c.id)),
  ...loadCases(join(import.meta.dirname, 'sqli-extended.cases')),
  ...LEARNED_CASES,
];
