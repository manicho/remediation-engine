/**
 * The change a round proposes, and the checks that keep it inside the limits of the loop (ADR-040).
 * `build.ts` writes it, `measure.ts` and `open-pr.ts` check it again before using it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUNDLE_PATH, LEARNED_CASES_PATH, LEARNED_RULES_PATH, WRITABLE_PATHS } from './limits.ts';
import type { WritablePath } from './limits.ts';

export interface Change {
  readonly schemaVersion: '1.0.0';
  /** Commit of the engine the change applies to. */
  readonly baseSha: string;
  readonly ruleId: string;
  readonly caseId: string;
  /** Whole content of each file after the change. */
  readonly files: Readonly<Record<WritablePath, string>>;
}

export interface VerdictRow {
  readonly model: string;
  readonly group: string;
  readonly before: Counts;
  readonly after: Counts;
}

export interface Counts {
  readonly verified: number;
  readonly declined: number;
  readonly wrong: number;
}

/** What `measure.ts` publishes: aggregates only, nothing about a reserved case (D4). */
export interface Verdict {
  readonly schemaVersion: '1.0.0';
  readonly changeSha256: string;
  readonly accepted: boolean;
  readonly reason: string;
  /** Measured on a few public cases only: enough to exercise the loop, not to change the engine. */
  readonly rehearsal: boolean;
  readonly failure: {
    readonly source: string;
    readonly run: string;
    readonly model: string;
    readonly caseClass: string;
    readonly outcome: string;
  };
  readonly newCase: { readonly repeats: number; readonly before: number; readonly after: number };
  readonly rows: readonly VerdictRow[];
  readonly spentUsd: number;
}

export const sha256 = (data: string | Buffer): string =>
  createHash('sha256').update(data).digest('hex');

/** Reads a JSON artifact whose SHA-256 a trusted job recorded before anyone else ran (ADR-017). */
export function readPinned<T>(path: string, expected: string | undefined): T {
  if (!/^[0-9a-f]{64}$/.test(expected ?? '')) throw new Error(`No SHA-256 was given for ${path}.`);
  const data = readFileSync(path);
  if (sha256(data) !== expected) throw new Error(`${path} is not the file that was recorded.`);
  return JSON.parse(data.toString('utf8')) as T;
}

interface Rule {
  id: string;
  action: string;
  text: string;
  caseId: string;
}
const rulesOf = (json: string): Rule[] => (JSON.parse(json) as { rules: Rule[] }).rules;

/**
 * Why `change` is outside the limits, or an empty list. `engineDir` is a checkout of `baseSha`. The
 * rules and the cases may only grow, by one each: whatever was there stays as it was.
 */
export function changeProblems(change: Change, engineDir: string): string[] {
  const problems: string[] = [];
  const paths = Object.keys(change.files).sort();
  if (paths.join() !== [...WRITABLE_PATHS].sort().join()) {
    return [
      `the change must hold exactly ${WRITABLE_PATHS.join(', ')}; it holds ${paths.join(', ')}`,
    ];
  }
  if (!/^[0-9a-f]{40}$/.test(change.baseSha)) problems.push('the base commit is not a SHA');
  const current = (path: string) => readFileSync(join(engineDir, path), 'utf8');

  const before = rulesOf(current(LEARNED_RULES_PATH));
  const json = change.files[LEARNED_RULES_PATH];
  const after = rulesOf(json);
  if (json !== `${JSON.stringify({ rules: after }, null, 2)}\n`) {
    problems.push('the rules file holds something besides the rules');
  }
  if (
    after.length !== before.length + 1 ||
    JSON.stringify(after.slice(0, -1)) !== JSON.stringify(before)
  ) {
    problems.push('the change must append exactly one rule and keep the others');
  }
  const added = after.at(-1);
  if (added?.id !== change.ruleId || added.id !== `L${after.length}`) {
    problems.push('the new rule has the wrong id');
  }
  if (added?.caseId !== change.caseId || !/^l-[a-z0-9-]{1,40}$/.test(change.caseId)) {
    problems.push('the new rule does not name the new case');
  }

  const cases = current(LEARNED_CASES_PATH);
  const grown = change.files[LEARNED_CASES_PATH];
  const appended = grown.slice(cases.length);
  if (
    !grown.startsWith(cases) ||
    !appended.startsWith(`\n=== ${change.caseId}\n`) ||
    appended.split(/^=== /m).length !== 2
  ) {
    problems.push('the change must append exactly one case and keep the others');
  }
  if (change.files[BUNDLE_PATH].length === 0) problems.push('the bundle is empty');
  return problems;
}
