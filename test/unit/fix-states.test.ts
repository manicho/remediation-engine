import { describe, expect, it } from 'vitest';
import { FakeGitHub, ORIGINAL } from '../helpers/fake-github.ts';
import {
  FILE,
  FIXED,
  FIXED_NAME,
  VULNERABLE,
  VULNERABLE_NAME,
  close,
  mergedSqli,
  source,
  sqli,
} from '../helpers/fix-states.ts';

describe('state of the merged fixes (ADR-043): SQL injection', () => {
  it.each(['squash', 'merge', 'rebase'] as const)(
    '%s merge: kept, then reverted',
    async (method) => {
      const gh = mergedSqli(method);
      gh.push({ 'README.md': 'more work\n' });
      expect((await close(gh)).states).toEqual(['kept']);
      if (method === 'merge') gh.git('revert', '--no-edit', '-m', '1', 'HEAD~1');
      else gh.git('revert', '--no-edit', 'HEAD~1');
      const r = await close(gh, { merged: true });
      expect(r.states).toEqual(['reverted']);
      expect(r.record).toMatchObject({
        originalPullRequest: ORIGINAL,
        originalOutcome: 'merged',
        headSha: gh.head,
        complete: true,
        fixes: [
          {
            remediationPullRequest: 100,
            remediatorId: 'sqli-parameterize',
            runId: '42',
            model: 'claude-opus-5-6',
            state: 'reverted',
          },
        ],
      });
      expect(r.summary).toContain('0 kept, 1 reverted, 0 undetermined');
      // No remediation pull request was open: there is no closing to record.
      expect(r.outcome).toBeNull();
    },
  );

  const again = (call: string) => ({ [FILE]: source(call) });
  it.each<[string, Record<string, string | null>, string]>([
    [
      'reverted by hand, with another layout and other changes in the file',
      {
        [FILE]: `// Users.\n${source('pool.query(\n    // By id.\n    `SELECT * FROM users WHERE id = ${id}`,\n  )').replace('res.rows;', 'res.rows.slice(0, 10);')}`,
      },
      'reverted',
    ],
    [
      'reformatted',
      again('pool.query(\n    "SELECT * FROM users WHERE id = $1",\n    [\n      id,\n    ],\n  )'),
      'kept',
    ],
    ['the function renamed', { [FILE]: source(FIXED).replaceAll('findUser', 'loadUser') }, 'kept'],
    [
      'the query improved',
      again("pool.query('SELECT id, name FROM users WHERE id = $1', [id])"),
      'undetermined: changed',
    ],
    [
      'another vulnerable query written in its place',
      again('pool.query(`SELECT id FROM users WHERE id = ${id}`)'),
      'undetermined: changed',
    ],
    ['the query removed', again('db.find(id)'), 'undetermined: changed'],
    [
      'the old code back in another function, with the fixed one gone',
      { [FILE]: source(VULNERABLE).replaceAll('findUser', 'purgeUser') },
      'undetermined: changed',
    ],
    [
      'the old code back, with the fixed one moved to another function',
      { [FILE]: `${source(VULNERABLE)}\nexports.safe = (id) => ${FIXED};\n` },
      'undetermined: changed',
    ],
    [
      'the old code added next to the fixed one',
      { [FILE]: `${source(FIXED)}\nexports.other = (id) => ${VULNERABLE};\n` },
      'undetermined: changed',
    ],
    ['the file deleted', { [FILE]: null }, 'undetermined: file-not-found'],
    [
      'the file moved',
      { [FILE]: null, 'lib/users.js': source(FIXED) },
      'undetermined: file-not-found',
    ],
    [
      'the file moved with the old code',
      { [FILE]: null, 'lib/users.js': source(VULNERABLE) },
      'undetermined: file-not-found',
    ],
    [
      'a file that no longer parses',
      { [FILE]: `${source(VULNERABLE)}\n}}}` },
      'undetermined: file-not-readable',
    ],
    [
      'a directory in place of the file',
      { [FILE]: null, [`${FILE}/index.js`]: source(VULNERABLE) },
      'undetermined: file-not-readable',
    ],
  ])('%s', async (_name, files, state) => {
    const gh = mergedSqli();
    gh.push(files);
    expect((await close(gh)).states).toEqual([state]);
  });

  it('judges each fix of a file on its own', async () => {
    const gh = new FakeGitHub({ [FILE]: source(VULNERABLE) });
    const fix = gh.openFix([
      { files: { [FILE]: source(VULNERABLE, FIXED_NAME) }, plan: sqli() },
      { files: { [FILE]: source(FIXED, FIXED_NAME) }, plan: sqli() },
    ]);
    gh.merge(fix);
    gh.push({ [FILE]: source(FIXED, VULNERABLE_NAME) });
    expect((await close(gh)).states).toEqual(['reverted', 'kept']);
  });

  it('counts one of two equal queries of a function reverted', async () => {
    const twice = (a: string, b: string) =>
      `const { Pool } = require('pg');\nconst pool = new Pool();\nasync function f(id) {\n  await ${a};\n  await ${b};\n}\n`;
    const gh = new FakeGitHub({ [FILE]: twice(VULNERABLE, VULNERABLE) });
    gh.merge(
      gh.openFix([
        { files: { [FILE]: twice(VULNERABLE, FIXED) }, plan: sqli() },
        { files: { [FILE]: twice(FIXED, FIXED) }, plan: sqli() },
      ]),
    );
    gh.push({ [FILE]: twice(FIXED, VULNERABLE) });
    expect((await close(gh)).states?.sort()).toEqual(['kept', 'reverted']);
  });
});
