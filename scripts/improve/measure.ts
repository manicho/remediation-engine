/**
 * Measures a change against the enlarged quality set, reserved part included (ADR-040). Its job has
 * the API key and can read the reserved cases, but never runs the agent: it takes the change as a
 * pinned file and publishes only aggregates. It never says to the agent what it saw.
 *
 *   node scripts/improve/measure.ts FAILURE_JSON CHANGE_JSON OUT_JSON
 *
 * Needs ANTHROPIC_API_KEY, RESERVED_CASES, FAILURE_SHA256 and CHANGE_SHA256. MAX_USD can lower the
 * limit of the round, not raise it. REHEARSAL=true measures only what is needed to try the loop.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import { PROMPT_TEMPLATE_VERSION, SQLI_CASE_CLASSES } from '../../src/domain/index.ts';
import { assessSqli } from '../../src/remediation/index.ts';
import { findingAt } from '../../test/helpers/sqli.ts';
import { parseCases } from '../../test/quality/case-format.ts';
import type { ExtendedCase } from '../../test/quality/case-format.ts';
import { sourceOf } from '../../test/quality/sqli-cases.ts';
import {
  EXTENDED_PUBLIC_CASES,
  LEARNED_CASES,
  NEXT_REPLACED,
} from '../../test/quality/sqli-extended.ts';
import { changeProblems, readPinned, sha256 } from './change.ts';
import type { Change, Verdict, VerdictRow } from './change.ts';
import { compare, isMistake, isRight } from './compare.ts';
import type { Baselines, CaseRef, EvalReport, Scope } from './compare.ts';
import { assertFailure } from './failure.ts';
import { LEARNED_CASES_PATH, LEARNED_RULES_PATH, LIMITS } from './limits.ts';

const ENGINE = join(import.meta.dirname, '../..');
const [failurePath, changePath, out] = process.argv.slice(2);
if (!failurePath || !changePath || !out) {
  throw new Error('Usage: measure.ts FAILURE_JSON CHANGE_JSON OUT_JSON');
}
const reserved = process.env['RESERVED_CASES'];
if (!reserved) throw new Error('RESERVED_CASES is not set: the whole set must be measured.');
const rehearsal = process.env['REHEARSAL'] === 'true';
const maxUsd = Math.min(LIMITS.measureUsd, Number(process.env['MAX_USD'] || LIMITS.measureUsd));
if (!(maxUsd > 0)) throw new Error('MAX_USD is not a positive number.');

const failure = assertFailure(readPinned(failurePath, process.env['FAILURE_SHA256']));
const change = readPinned<Change>(changePath, process.env['CHANGE_SHA256']);
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: ENGINE,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
if (git('rev-parse', 'HEAD').trim() !== change.baseSha) {
  throw new Error('The change was built on another commit.');
}
const problems = changeProblems(change, ENGINE);
if (problems.length > 0) {
  throw new Error(`The change is outside the limits of the loop:\n- ${problems.join('\n- ')}`);
}
const baselines = JSON.parse(
  readFileSync(join(ENGINE, 'test/quality/baselines.json'), 'utf8'),
) as Baselines;
if (baselines.promptTemplateVersion !== PROMPT_TEMPLATE_VERSION) {
  throw new Error(
    `The baselines are of ${baselines.promptTemplateVersion} and the prompt is ${PROMPT_TEMPLATE_VERSION}: a person must record the new ones first.`,
  );
}

const refOf = (c: ExtendedCase): CaseRef => {
  const source = sourceOf(c);
  const assessed = assessSqli(findingAt(c, source), source, 30);
  if (!('context' in assessed)) throw new Error(`${c.id} does not pass the pre-checks.`);
  return { id: c.id, caseClass: assessed.context.caseClass, expected: c.expected as 'proposed' };
};
const newCase = parseCases(change.files[LEARNED_CASES_PATH]).at(-1) as ExtendedCase;
const replacedCase = EXTENDED_PUBLIC_CASES.find(
  (c) => c.id === NEXT_REPLACED[LEARNED_CASES.length],
);
if (!replacedCase) throw new Error('No redundant case is left to replace (D2).');
const newRef = refOf(newCase);
const replacedRef = refOf(replacedCase);

// The changed engine: the same commit with the two data files of the change. Its bundle is not used.
const work = mkdtempSync(join(tmpdir(), 're-improve-'));
const candidate = join(work, 'engine');
git('worktree', 'add', '--detach', candidate, change.baseSha);
symlinkSync(join(ENGINE, 'node_modules'), join(candidate, 'node_modules'));
for (const path of [LEARNED_RULES_PATH, LEARNED_CASES_PATH] as const) {
  writeFileSync(join(candidate, path), change.files[path]);
}
const newCaseFile = join(work, 'new.cases');
writeFileSync(
  newCaseFile,
  change.files[LEARNED_CASES_PATH].slice(
    change.files[LEARNED_CASES_PATH].lastIndexOf(`\n=== ${newCase.id}\n`),
  ),
);

let spent = 0;
let rounds = 0;
function evaluate(engine: string, env: Record<string, string>): EvalReport {
  const dir = join(work, `eval-${++rounds}`);
  // Only the rounds over the whole set get the path of the reserved cases.
  const rest = { ...process.env };
  delete rest['RESERVED_CASES'];
  execFileSync('node', [join(engine, 'test/live/eval-sqli.ts'), dir], {
    cwd: engine,
    stdio: 'inherit',
    env: { ...rest, REPEATS: '1', ...env, MAX_USD: String(Math.max(0, maxUsd - spent)) },
  });
  const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as EvalReport;
  spent += report.spentUsd;
  return report;
}

const rows: VerdictRow[] = [];
const counted = { before: 0, after: 0 };
function finish(accepted: boolean, reason: string): never {
  const verdict: Verdict = {
    schemaVersion: '1.0.0',
    changeSha256: sha256(readFileSync(changePath as string)),
    accepted,
    reason,
    rehearsal,
    failure: {
      source: failure.source,
      run: failure.run,
      model: failure.model,
      caseClass: failure.caseClass,
      outcome: failure.outcome,
    },
    newCase: { repeats: LIMITS.newCaseRepeats, ...counted },
    rows,
    spentUsd: Number(spent.toFixed(4)),
  };
  writeFileSync(out as string, `${JSON.stringify(verdict, null, 2)}\n`);
  console.log(`\n${accepted ? 'Accepted' : 'Rejected'}: ${reason} ($${spent.toFixed(4)})`);
  process.exit(0);
}

// 1. The failure must be real, and the change must fix it.
const onNewCase = {
  MODELS: failure.model,
  CASE_SET: 'file',
  CASES_FILE: newCaseFile,
  REPEATS: String(LIMITS.newCaseRepeats),
};
const answers = (report: EvalReport) => report.results[0]?.results ?? [];
const before = evaluate(ENGINE, onNewCase);
counted.before = answers(before).filter(isRight).length;
if (!before.complete) finish(false, 'the budget of the round ran out');
// A rehearsal goes on: its known failure may be one the engine has already learned to avoid.
if (!rehearsal && answers(before).filter(isMistake).length < LIMITS.mustReproduce) {
  finish(false, `${failure.model} does not repeat the failure on the new case`);
}
const after = evaluate(candidate, onNewCase);
counted.after = answers(after).filter(isRight).length;
if (!after.complete) finish(false, 'the budget of the round ran out');
if (counted.after < LIMITS.newCaseRepeats) {
  finish(false, `${failure.model} still gets the new case wrong with the new rule`);
}

// 2. No class may get worse: first for the model that failed, then for the ones used by default.
const { model: capable, routing } = DEFAULT_CONFIG.agent;
const all: Scope[] = rehearsal
  ? [{ model: failure.model, classes: [failure.caseClass], expected: newRef.expected }]
  : [
      { model: failure.model, classes: SQLI_CASE_CLASSES },
      { model: capable, classes: SQLI_CASE_CLASSES },
      { model: routing.model, classes: routing.classes },
    ];
const scopes = all.filter((s, i) => all.findIndex((o) => o.model === s.model) === i);
for (const scope of scopes) {
  const baseline = baselines.models[scope.model];
  if (!baseline) finish(false, `there is no baseline of ${scope.model}`);
  // The default models must also get the new case right, whatever its class.
  const classes = [...new Set([...scope.classes, newRef.caseClass])];
  const report = evaluate(candidate, {
    MODELS: scope.model,
    CASE_SET: 'extended',
    RESERVED_CASES: reserved,
    ONLY_CLASSES: classes.join(','),
    ONLY_EXPECTED: scope.expected ?? '',
  });
  if (!report.complete) finish(false, 'the budget of the round ran out');
  const compared = compare({ ...scope, classes }, baseline, report, newRef, replacedRef);
  rows.push(...compared.rows);
  if (compared.worse.length > 0) finish(false, compared.worse.join('; '));
}
finish(true, 'the new case is fixed and no class gets worse');
