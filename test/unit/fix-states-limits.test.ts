import { describe, expect, it } from 'vitest';
import { FIX_STATE_LIMITS } from '../../src/pipeline/fix-states.ts';
import { fixTarget } from '../../src/remediation/index.ts';
import { FEATURE, FakeGitHub } from '../helpers/fake-github.ts';
import {
  FILE,
  FIXED,
  LOCK,
  VULNERABLE,
  close,
  dep,
  json5,
  lock,
  mergedJson5,
  mergedSqli,
  source,
  sqli,
} from '../helpers/fix-states.ts';

describe('state of the merged fixes: force-push and heads', () => {
  it('a rewritten branch that keeps the fix: kept', async () => {
    const gh = mergedSqli();
    gh.git('reset', '-q', '--soft', 'HEAD~1');
    gh.push({ 'README.md': 'x\n' }, 'feat: all in one');
    expect((await close(gh)).states).toEqual(['kept']);
  });

  it('a rewritten branch without the fix: reverted', async () => {
    const gh = mergedSqli();
    gh.git('reset', '-q', '--hard', 'HEAD~1');
    gh.push({ 'README.md': 'x\n' });
    expect((await close(gh)).states).toEqual(['reverted']);
  });

  it('a branch moved back to before the merge: reverted while the branch proves it', async () => {
    const gh = mergedSqli();
    gh.git('reset', '-q', '--hard', 'HEAD~1');
    expect((await close(gh)).states).toEqual(['reverted']);
    const headSha = gh.head;
    gh.git('checkout', '-q', '--detach');
    gh.git('branch', '-q', '-D', FEATURE);
    expect((await close(gh, { headSha })).states).toEqual(['undetermined: head-before-merge']);
  });

  it('an event with a head from before the merge proves nothing', async () => {
    const gh = mergedSqli();
    expect((await close(gh, { headSha: gh.git('rev-parse', 'HEAD~1') })).states).toEqual([
      'undetermined: head-before-merge',
    ]);
  });

  it('reads the last commit when the branch is already deleted', async () => {
    const gh = mergedSqli();
    const headSha = gh.head;
    gh.git('checkout', '-q', '--detach');
    gh.git('branch', '-q', '-D', FEATURE);
    expect((await close(gh, { headSha })).states).toEqual(['kept']);
  });
});

describe('state of the merged fixes: npm dependencies', () => {
  it('kept while the version stays, whatever happens to the rest of the lockfile', async () => {
    const gh = mergedJson5();
    gh.push({
      [LOCK]: lock({ 'node_modules/ms': '2.1.3', 'node_modules/json5': '2.2.2' }, { json5: '*' }),
    });
    expect((await close(gh)).states).toEqual(['kept']);
  });

  it.each<[string, string, string]>([
    ['back to the vulnerable version', json5('2.2.1'), 'reverted'],
    ['up to another version', json5('2.2.3'), 'undetermined: changed'],
    ['down to another version', json5('2.2.0'), 'undetermined: changed'],
    ['uninstalled', lock({}), 'undetermined: changed'],
    ['a lockfile that is not JSON', '<<<<<<< HEAD\n', 'undetermined: file-not-readable'],
    [
      'the vulnerable version back only through another package',
      lock({ 'node_modules/a': '1.0.0', 'node_modules/json5': '2.2.1' }, { a: '1' }),
      'undetermined: changed',
    ],
    [
      'the vulnerable version added next to the fixed one',
      lock(
        { 'node_modules/json5': '2.2.2', 'node_modules/a/node_modules/json5': '2.2.1' },
        { json5: '^2.2.1' },
      ),
      'undetermined: changed',
    ],
  ])('%s', async (_name, text, state) => {
    const gh = mergedJson5();
    gh.push({ [LOCK]: text });
    expect((await close(gh)).states).toEqual([state]);
  });

  it('the vulnerable version back in its place, with as many copies of both as after the fix', async () => {
    const copies = (top: string, holder: string, nested: string) =>
      lock(
        { 'node_modules/json5': top, [`node_modules/${holder}/node_modules/json5`]: nested },
        { json5: '^2.2.1' },
      );
    const gh = new FakeGitHub({ [LOCK]: copies('2.2.1', 'b', '2.2.2') });
    // npm moved the copies when it updated the package.
    const fixed = { [LOCK]: copies('2.2.2', 'a', '2.2.1') };
    gh.merge(gh.openFix([{ files: fixed, plan: dep('json5', '2.2.1', '2.2.2') }]));
    expect((await close(gh)).states).toEqual(['kept']);
    gh.push({ [LOCK]: copies('2.2.1', 'b', '2.2.2') });
    expect((await close(gh)).states).toEqual(['reverted']);
  });

  it('judges each dependency, also in a subdirectory', async () => {
    const at = (a: string, b: string) => ({
      'app/package-lock.json': lock({ 'node_modules/@x/a': a, 'node_modules/b': b }),
    });
    const gh = new FakeGitHub(at('1.0.0', '1.0.0'));
    gh.merge(
      gh.openFix([
        { files: at('1.0.1', '1.0.0'), plan: dep('@x/a', '1.0.0', '1.0.1', 'app') },
        { files: at('1.0.1', '1.0.1'), plan: dep('b', '1.0.0', '1.0.1', 'app') },
      ]),
    );
    gh.push(at('1.0.1', '1.0.0'));
    expect((await close(gh)).states).toEqual(['kept', 'reverted']);
  });

  it('reads a lockfile over 1 MB, and not one over the limit', async () => {
    const big = (version: string, bytes: number) => `${json5(version)}${' '.repeat(bytes)}`;
    const gh = mergedJson5();
    gh.push({ [LOCK]: big('2.2.1', 2 * 1024 * 1024) });
    expect((await close(gh)).states).toEqual(['reverted']);
    gh.push({ [LOCK]: big('2.2.1', FIX_STATE_LIMITS.fileBytes) });
    expect((await close(gh)).states).toEqual(['undetermined: file-not-readable']);
    expect(gh.calls.filter((c) => c.includes('/git/blobs/'))).toEqual([]);
  });
});

describe('state of the merged fixes: several pull requests', () => {
  it('records the closing of the open one and the state of the merged ones', async () => {
    const gh = mergedJson5();
    gh.push({ [FILE]: source(VULNERABLE) });
    gh.merge(gh.openFix([{ files: { [FILE]: source(FIXED) }, plan: sqli() }]));
    gh.push({ [FILE]: source(VULNERABLE) });
    const open = gh.openFix([{ files: { [FILE]: source(FIXED) }, plan: sqli() }]);
    const r = await close(gh);
    expect(r.outcome).toMatchObject({
      remediationPullRequest: open.number,
      outcome: 'closed',
      endedBy: 'original-pull-request',
    });
    expect(r.record?.fixes.map((f) => [f.remediationPullRequest, f.state])).toEqual([
      [101, 'reverted'],
      [100, 'kept'],
    ]);
    // Closing and deleting come before any of it.
    const signal = gh.calls.findIndex((c) => c.startsWith('GET /contents/'));
    expect(gh.calls.indexOf('PATCH /pulls/102')).toBeLessThan(signal);
    expect(gh.calls.indexOf(`DELETE /git/refs/heads/${open.branch}`)).toBeLessThan(signal);
  });

  it('a fix merged again after a revert stands, also for the first pull request', async () => {
    const gh = mergedSqli();
    gh.git('revert', '--no-edit', 'HEAD');
    gh.merge(gh.openFix([{ files: { [FILE]: source(FIXED) }, plan: sqli() }]));
    expect((await close(gh)).states).toEqual(['kept', 'kept']);
  });

  it('a person undid the fix before merging it: not a revert', async () => {
    const gh = new FakeGitHub({ [FILE]: source(VULNERABLE) });
    const fix = gh.openFix([{ files: { [FILE]: source(FIXED) }, plan: sqli() }]);
    gh.amendFix(fix, { [FILE]: source(VULNERABLE), 'NOTES.md': 'x\n' });
    gh.merge(fix);
    const r = await close(gh);
    expect(r.states).toEqual(['undetermined: changed-before-merge']);
  });

  it('commits of other people are not fixes, with or without the prefix of the engine', async () => {
    const gh = new FakeGitHub({ [FILE]: source(VULNERABLE) });
    const fix = gh.openFix([]);
    gh.amendFix(fix, { [FILE]: source(FIXED) });
    gh.merge(fix);
    const r = await close(gh);
    expect(r.code).toBe(0);
    expect(r.record).toBeUndefined();
  });

  it('ignores a pull request merged into another branch', async () => {
    const gh = mergedSqli();
    Object.assign(gh.pulls[0] as object, { base: 'other' });
    expect((await close(gh)).record).toBeUndefined();
  });

  it('looks at a bounded number of pull requests and says the record is not complete', async () => {
    const gh = mergedSqli();
    const [first] = gh.pulls;
    while (gh.pulls.length <= FIX_STATE_LIMITS.pullRequests) {
      gh.pulls.push({ ...(first as (typeof gh.pulls)[number]), number: 100 + gh.pulls.length });
    }
    const { record } = await close(gh);
    expect(record?.complete).toBe(false);
    expect(record?.fixes).toHaveLength(FIX_STATE_LIMITS.pullRequests);
  });
});

describe('state of the merged fixes: safety', () => {
  it('writes nothing through the API, and no code, path or commit message in the record', async () => {
    const gh = mergedSqli();
    gh.git('revert', '--no-edit', 'HEAD');
    const r = await close(gh);
    expect(gh.calls.every((c) => c.startsWith('GET '))).toBe(true);
    expect(r.text).not.toMatch(/SELECT|users|parameterize SQL|pool/);
  });

  it('does nothing for a fork', async () => {
    const gh = mergedSqli();
    const r = await close(gh, { fork: true });
    expect([r.code, r.record, gh.calls]).toEqual([0, undefined, []]);
  });

  it.each<[string, RegExp, string[] | undefined, boolean]>([
    ['the content', /^\/contents\//, ['undetermined: api-error'], true],
    ['the comparison', /^\/compare\/\w+\.\.\./, ['undetermined: api-error'], true],
    ['the commits', /^\/pulls\/\d+\/commits$/, [], false],
  ])('an error reading %s leaves the cleanup green', async (_name, path, states, complete) => {
    const gh = mergedSqli();
    gh.git('revert', '--no-edit', 'HEAD');
    gh.intercept = (_m, p) => (path.test(p) ? new Response('{}', { status: 403 }) : undefined);
    const r = await close(gh);
    expect([r.code, r.states, r.record?.complete]).toEqual([0, states, complete]);
  });

  it('an error listing the pull requests still closes the open one', async () => {
    const gh = new FakeGitHub({ [FILE]: source(VULNERABLE) });
    const open = gh.openFix([{ files: { [FILE]: source(FIXED) }, plan: sqli() }]);
    let lists = 0;
    gh.intercept = (_m, p) =>
      p === '/pulls' && ++lists > 1 ? new Response('{}', { status: 403 }) : undefined;
    const r = await close(gh);
    expect(r.code).toBe(0);
    expect(open.state).toBe('closed');
    expect(r.outcome).toMatchObject({ outcome: 'closed' });
    expect(r.record).toMatchObject({ complete: false, fixes: [] });
  });

  it('stops at the limit of requests', async () => {
    const files = Array.from({ length: 36 }, (_, i) => `src/f${i}.js`);
    const all = (call: string) => Object.fromEntries(files.map((f) => [f, source(call)]));
    const gh = new FakeGitHub(all(VULNERABLE));
    gh.merge(gh.openFix(files.map((f) => ({ files: { [f]: source(FIXED) }, plan: sqli(f) }))));
    const r = await close(gh);
    expect(r.code).toBe(0);
    expect(r.states?.slice(0, 5)).toEqual(Array(5).fill('kept'));
    expect(r.states?.at(-1)).toBe('undetermined: limit-reached');
    expect(r.states).toHaveLength(36);
    // The cleanup itself sends two.
    expect(gh.calls.length).toBeLessThanOrEqual(FIX_STATE_LIMITS.requests + 2);
  });
});

describe('fixTarget', () => {
  it('reads only the subjects the engine writes', () => {
    expect(
      fixTarget('fix(deps): bump a 1.0.0 -> 1.0.1 in apps/web (GHSA-x, GHSA-y +2 more)'),
    ).toEqual({
      kind: 'dependency',
      path: 'apps/web/package-lock.json',
      packageName: 'a',
      from: '1.0.0',
      to: '1.0.1',
    });
    expect(fixTarget('fix(deps): bump a')).toBeUndefined();
    expect(fixTarget('chore: x\n\nfix(security): parameterize SQL query in a.js')).toBeUndefined();
  });
});
