/** Runs the measurement of `test/live/eval-sqli.ts` as a child process (ADR-040). */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EvalReport } from './compare.ts';
import { LIMITS } from './limits.ts';

/**
 * `engine` is the checkout to measure and `env` the settings of the round. The path of the reserved
 * cases is only passed on when the round asks for it.
 */
export function evaluate(engine: string, env: Record<string, string>): EvalReport {
  const dir = mkdtempSync(join(tmpdir(), 're-eval-'));
  const rest = { ...process.env };
  delete rest['RESERVED_CASES'];
  execFileSync('node', [join(engine, 'test/live/eval-sqli.ts'), dir], {
    cwd: engine,
    stdio: 'inherit',
    env: { ...rest, REPEATS: '1', ...env },
  });
  return JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as EvalReport;
}

/** Asks `model` one case, given as a block of the quality set, `LIMITS.newCaseRepeats` times. */
export function askCase(engine: string, model: string, block: string, maxUsd: number) {
  const file = join(mkdtempSync(join(tmpdir(), 're-case-')), 'new.cases');
  writeFileSync(file, `\n${block}`);
  const report = evaluate(engine, {
    MODELS: model,
    CASE_SET: 'file',
    CASES_FILE: file,
    REPEATS: String(LIMITS.newCaseRepeats),
    MAX_USD: String(maxUsd),
  });
  return { report, answers: report.results[0]?.results ?? [] };
}
