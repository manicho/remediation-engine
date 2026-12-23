/**
 * Turns the agent's proposal into a change of the engine (ADR-040). It runs without secrets: the
 * proposal is checked again, applied as data, and must pass the unit tests of the engine and be
 * detected by the real analyzer before anything is spent on measuring it.
 *
 *   node scripts/improve/build.ts FAILURE_JSON PROPOSAL_JSON OUT_JSON
 *
 * FAILURE_SHA256 and PROPOSAL_SHA256 pin both files. The working tree must be clean: the change is
 * left applied in it.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LearnedRule } from '../../src/domain/index.ts';
import { EXTENDED_PUBLIC_CASES } from '../../test/quality/sqli-extended.ts';
import { readPinned } from './change.ts';
import type { Change } from './change.ts';
import { assertFailure } from './failure.ts';
import { BUNDLE_PATH, LEARNED_CASES_PATH, LEARNED_RULES_PATH, WRITABLE_PATHS } from './limits.ts';
import { assertProposal, caseBlock, proposalProblems } from './proposal.ts';

const ENGINE = join(import.meta.dirname, '../..');
const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, { cwd: ENGINE, stdio: 'inherit' });
const git = (...args: string[]) => execFileSync('git', args, { cwd: ENGINE, encoding: 'utf8' });
const read = (path: string) => readFileSync(join(ENGINE, path), 'utf8');

const [failurePath, proposalPath, out] = process.argv.slice(2);
if (!failurePath || !proposalPath || !out) {
  throw new Error('Usage: build.ts FAILURE_JSON PROPOSAL_JSON OUT_JSON');
}
if (git('status', '--porcelain').trim() !== '') throw new Error('The working tree is not clean.');
const failure = assertFailure(readPinned(failurePath, process.env['FAILURE_SHA256']));
const proposal = assertProposal(readPinned(proposalPath, process.env['PROPOSAL_SHA256']));
const problems = proposalProblems(proposal, failure, EXTENDED_PUBLIC_CASES);
if (problems.length > 0) {
  throw new Error(`The proposal is outside the limits of the loop:\n- ${problems.join('\n- ')}`);
}

const { rules } = JSON.parse(read(LEARNED_RULES_PATH)) as { rules: LearnedRule[] };
const n = rules.length + 1;
const caseId = `l-${n}-${failure.caseClass}-${failure.driver}`;
const rule: LearnedRule = { id: `L${n}`, ...proposal.rule, caseId };
writeFileSync(
  join(ENGINE, LEARNED_RULES_PATH),
  `${JSON.stringify({ rules: [...rules, rule] }, null, 2)}\n`,
);
writeFileSync(
  join(ENGINE, LEARNED_CASES_PATH),
  `${read(LEARNED_CASES_PATH)}\n${caseBlock(proposal, failure, caseId)}`,
);
run('npm', 'run', 'build');
run('npx', 'vitest', 'run');
run(
  'npx',
  'vitest',
  'run',
  '--config',
  'vitest.integration.config.ts',
  'test/integration/quality-detection.test.ts',
);

const changed = git('status', '--porcelain')
  .split('\n')
  .filter(Boolean)
  .map((l) => l.slice(3));
const outside = changed.filter((p) => !(WRITABLE_PATHS as readonly string[]).includes(p));
if (outside.length > 0) throw new Error(`Files outside the limits changed: ${outside.join(', ')}`);
const change: Change = {
  schemaVersion: '1.0.0',
  baseSha: git('rev-parse', 'HEAD').trim(),
  ruleId: rule.id,
  caseId,
  files: {
    [LEARNED_RULES_PATH]: read(LEARNED_RULES_PATH),
    [LEARNED_CASES_PATH]: read(LEARNED_CASES_PATH),
    [BUNDLE_PATH]: read(BUNDLE_PATH),
  },
};
writeFileSync(out, JSON.stringify(change));
console.log(`Rule ${rule.id} (${rule.action}): ${rule.text}`);
console.log(`Case ${caseId}, for the class ${failure.caseClass}.`);
