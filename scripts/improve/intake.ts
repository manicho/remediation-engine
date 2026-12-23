/**
 * First step of the improvement loop (ADR-040): turns a recorded failure into the facts the agent
 * may see. It runs without the API key, the reserved cases or any write permission.
 *
 *   node scripts/improve/intake.ts known ID OUT_JSON
 *   GH_TOKEN=… GH_REPO=owner/repo node scripts/improve/intake.ts discard|closed RUN_ID OUT_JSON
 *
 * `known` takes a failure of test/quality/known-failures.json. `discard` reads the record of an
 * engine run, and `closed` the record of a remediation pull request that ended.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RemediationOutcome, RunRecord } from '../../src/domain/index.ts';
import { assessSqli } from '../../src/remediation/index.ts';
import { findingAt } from '../../test/helpers/sqli.ts';
import { sourceOf } from '../../test/quality/sqli-cases.ts';
import { EXTENDED_PUBLIC_CASES } from '../../test/quality/sqli-extended.ts';
import { discardsOf, fromKnownFailure, rejectionsOf } from './failure.ts';
import type { Failure, KnownFailure } from './failure.ts';

const ENGINE = join(import.meta.dirname, '../..');

/** Reads `file` of the last attempt of a run, from the artifact the engine uploaded. */
function download<T>(kind: 'run' | 'outcome', runId: string, file: string): T {
  if (!/^[0-9]{1,20}$/.test(runId)) throw new Error('A run id must be a number.');
  const dir = mkdtempSync(join(tmpdir(), 're-intake-'));
  const pattern = `remediation-engine-${kind}-${runId}-*`;
  execFileSync('gh', ['run', 'download', runId, '--pattern', pattern, '--dir', dir], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const attempts = readdirSync(dir).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const last = attempts.at(-1);
  if (!last) throw new Error(`Run ${runId} has no "${kind}" record.`);
  return JSON.parse(readFileSync(join(dir, last, file), 'utf8')) as T;
}

function known(id: string): Failure[] {
  const list = JSON.parse(
    readFileSync(join(ENGINE, 'test/quality/known-failures.json'), 'utf8'),
  ) as { failures: KnownFailure[] };
  const failure = list.failures.find((f) => f.id === id);
  const source = EXTENDED_PUBLIC_CASES.find((c) => c.id === failure?.caseId);
  if (!failure || !source) throw new Error('No known failure of a public case has that id.');
  const text = sourceOf(source);
  const assessed = assessSqli(findingAt(source, text), text, 30);
  if (!('context' in assessed)) throw new Error('The case does not pass the pre-checks.');
  return [fromKnownFailure(failure, source, assessed.context.caseClass)];
}

const [kind, reference, out] = process.argv.slice(2);
if (!kind || !reference || !out) throw new Error('Usage: intake.ts KIND REFERENCE OUT_JSON');
const recordOf = (id: string) => download<RunRecord>('run', id, 'remediation-run.json');
let failures: Failure[];
if (kind === 'known') failures = known(reference);
else if (kind === 'discard') failures = discardsOf(recordOf(reference), reference);
else if (kind === 'closed') {
  const outcome = download<RemediationOutcome>('outcome', reference, 'remediation-outcome.json');
  failures = rejectionsOf(outcome, recordOf);
} else throw new Error(`Unknown kind "${kind}".`);

const [failure] = failures;
if (!failure) throw new Error('That record holds no failed SQL injection fix.');
// One round deals with one failure; the others need rounds of their own.
console.log(`Failures found: ${failures.length}. Using the first one:`);
console.log(JSON.stringify(failure, null, 2));
writeFileSync(out, `${JSON.stringify(failure, null, 2)}\n`);
