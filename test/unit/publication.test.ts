import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Remediation } from '../../src/domain/index.ts';
import { GitHubApiError, RequestLimitError } from '../../src/github/index.ts';
import {
  applyUnifiedDiff,
  cleanupRemediation,
  commitMessageWithTrailers,
  originalPullRequest,
  parseTrailers,
  publishRemediations,
  publishedFixes,
  remediationBranch,
  removeLeftovers,
} from '../../src/publication/index.ts';
import type { LeftoverInput, PublishInput, ScmPort } from '../../src/publication/index.ts';
import { sha256Hex } from '../../src/shared/index.ts';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' });

/** Real `git diff` output between two contents of the same file, as the engine produces it. */
function realDiff(files: Record<string, [string, string]>): string {
  const dir = mkdtempSync(join(tmpdir(), 're-diff-'));
  git(dir, 'init', '-q');
  for (const [p, [before]] of Object.entries(files)) writeFileSync(join(dir, p), before);
  git(dir, 'add', '-A');
  git(
    dir,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@users.noreply.github.com',
    'commit',
    '-qm',
    'x',
  );
  for (const [p, [, after]] of Object.entries(files)) writeFileSync(join(dir, p), after);
  return git(dir, '-c', 'core.quotepath=off', 'diff', '--no-color', '--no-renames');
}

describe('applyUnifiedDiff', () => {
  const cases: [string, string, string][] = [
    ['changes a middle line', 'a\nb\nc\nd\ne\nf\ng\nh\n', 'a\nb\nc\nX\ne\nf\ng\nh\n'],
    ['adds and removes lines', 'a\nb\nc\n', 'a\nc\nz\nw\n'],
    ['file without a final newline (changed last line)', 'a\nb\nlast', 'a\nb\nLAST'],
    ['file without a final newline (changed first line)', 'a\nb\nlast', 'A\nb\nlast'],
    ['adds the final newline', 'a\nb', 'a\nb\n'],
    ['removes the final newline', 'a\nb\n', 'a\nb'],
    [
      'two distant hunks',
      `${'x\n'.repeat(30)}m\n${'y\n'.repeat(30)}`,
      `${'x\n'.repeat(15)}Q\n${'x\n'.repeat(14)}m\n${'y\n'.repeat(29)}Z\n`,
    ],
    ['blank context lines', 'a\n\nb\n\nc\n', 'a\n\nB\n\nc\n'],
  ];
  it.each(cases)('reproduces git: %s', (_name, before, after) => {
    const diff = realDiff({ 'f.txt': [before, after] });
    expect(applyUnifiedDiff({ 'f.txt': before }, diff)).toEqual({ 'f.txt': after });
  });

  it('handles several files in one diff', () => {
    const diff = realDiff({ 'a.json': ['{"a":1}\n', '{"a":2}\n'], 'b.json': ['x\n', 'y\n'] });
    expect(applyUnifiedDiff({ 'a.json': '{"a":1}\n', 'b.json': 'x\n' }, diff)).toEqual({
      'a.json': '{"a":2}\n',
      'b.json': 'y\n',
    });
  });

  it('refuses a patch whose context does not match (no fuzz)', () => {
    const diff = realDiff({ 'f.txt': ['a\nb\nc\n', 'a\nB\nc\n'] });
    expect(() => applyUnifiedDiff({ 'f.txt': 'a\nDIFFERENT\nc\n' }, diff)).toThrow(
      /does not apply/,
    );
  });

  it('refuses renames, mode changes, new files and unknown files', () => {
    expect(() => applyUnifiedDiff({}, 'not a diff')).toThrow();
    const newFile =
      'diff --git a/n b/n\nnew file mode 100644\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+x\n';
    expect(() => applyUnifiedDiff({ n: '' }, newFile)).toThrow(/type of/);
    expect(() => applyUnifiedDiff({}, 'diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b\n')).toThrow(
      /No content/,
    );
    expect(() => applyUnifiedDiff({ y: 'a' }, 'diff --git a/x b/y\n')).toThrow(/rename/);
  });
});

describe('trailers', () => {
  const r = {
    commitMessage: 'fix(deps): bump a 1.0.0 -> 1.0.1 (GHSA-x)\n\nBody.',
    findingIds: ['b', 'a'],
  } as unknown as Remediation;
  it('are appended and parse back', () => {
    const msg = commitMessageWithTrailers(r, {
      runId: '9',
      baseSha: 'c'.repeat(40),
      engineVersion: '1.2.3',
    });
    expect(msg).toContain('Remediation-Finding-Id: a\nRemediation-Finding-Id: b');
    expect(parseTrailers(msg)).toMatchObject({
      'Remediation-Run-Id': '9',
      'Remediation-Base-Sha': 'c'.repeat(40),
      'Remediation-Engine-Version': '1.2.3',
      'Remediation-Finding-Id': 'a',
    });
    expect(msg.split('\n')[0]).toBe('fix(deps): bump a 1.0.0 -> 1.0.1 (GHSA-x)');
  });
  it('are not read from the body of a commit', () => {
    expect(parseTrailers('subject\n\nRemediation-Run-Id: 1\n\nplain last paragraph')).toEqual({});
  });
});

// ---------------------------------------------------------------------------------------------
// publisher against an in-memory SCM

const HEAD = 'a'.repeat(40);
const sha = (label: string): string => sha256Hex(label).slice(0, 40);

class FakeScm implements ScmPort {
  state: 'open' | 'closed' | 'merged' = 'open';
  files = new Map<string, string>([['package.json', '{"dep":"^1.0.0"}\n']]);
  headSha = HEAD;
  branches = new Map<string, string>();
  commits = new Map<
    string,
    { message: string; treeSha: string; parents: string[]; authorType: string }
  >();
  trees = new Map<string, Record<string, string>>();
  blobs = new Map<string, string>();
  pulls: {
    number: number;
    head: string;
    base: string;
    title: string;
    body: string;
    state: string;
  }[] = [];
  comments: { n: number; body: string }[] = [];
  deleted: string[] = [];
  forceUpdates: string[] = [];
  failCreateWith: GitHubApiError | undefined;

  constructor() {
    this.trees.set('tree-head', Object.fromEntries([...this.files].map(([p, c]) => [p, sha(c)])));
    this.commits.set(HEAD, {
      message: 'head',
      treeSha: 'tree-head',
      parents: [],
      authorType: 'User',
    });
  }
  /** When the original pull request ended, or that of another one by its number. */
  closedAt = new Map<number, string>();
  getPullRequest = async (n: number) => ({
    state: this.closedAt.has(n) ? ('closed' as const) : this.state,
    headSha: this.headSha,
    headRef: 'feature',
    baseRef: 'main',
    closedAt: this.closedAt.get(n) ?? null,
  });
  listBranches = async (prefix: string) =>
    [...this.branches.keys()].filter((b) => b.startsWith(prefix));
  getBranchSha = async (b: string) => this.branches.get(b) ?? null;
  getCommit = async (s: string) => {
    const c = this.commits.get(s);
    if (!c) throw new Error('no commit');
    return { sha: s, message: c.message, treeSha: c.treeSha, parents: c.parents };
  };
  compareCommits = async (base: string, head: string) => {
    const out = [];
    for (
      let cur: string | undefined = head;
      cur && cur !== base;
      cur = this.commits.get(cur)?.parents[0]
    ) {
      const c = this.commits.get(cur);
      if (!c) break;
      out.unshift({ sha: cur, message: c.message, authorLogin: 'x', authorType: c.authorType });
    }
    return out;
  };
  getFileText = async (p: string) => this.files.get(p) as string;
  createBlob = async (content: string) => {
    const s = sha(`blob:${content}`);
    this.blobs.set(s, content);
    return s;
  };
  createTree = async (baseTree: string, entries: readonly { path: string; blobSha: string }[]) => {
    const tree = { ...(this.trees.get(baseTree) ?? {}) };
    for (const e of entries) tree[e.path] = e.blobSha;
    const s = sha(`tree:${JSON.stringify(tree)}`);
    this.trees.set(s, tree);
    return s;
  };
  createCommit = async (message: string, treeSha: string, parent: string) => {
    const s = sha(`commit:${message}:${treeSha}:${parent}`);
    this.commits.set(s, { message, treeSha, parents: [parent], authorType: 'Bot' });
    return s;
  };
  createBranch = async (b: string, s: string) => {
    if (this.failCreateWith) throw this.failCreateWith;
    this.branches.set(b, s);
  };
  forceUpdateBranch = async (b: string, s: string) => {
    this.forceUpdates.push(b);
    this.branches.set(b, s);
  };
  deleteBranch = async (b: string) => {
    this.deleted.push(b);
    this.branches.delete(b);
  };
  findOpenPullRequest = async (b: string) => {
    const p = this.pulls.find((x) => x.head === b && x.state === 'open');
    return p ? { number: p.number, url: `https://x/pull/${p.number}`, baseRef: p.base } : null;
  };
  createPullRequest = async (spec: { title: string; head: string; base: string; body: string }) => {
    const n = 100 + this.pulls.length;
    this.pulls.push({ number: n, state: 'open', ...spec });
    return { number: n, url: `https://x/pull/${n}`, baseRef: spec.base };
  };
  updatePullRequest = async (
    n: number,
    patch: { title?: string; body?: string; state?: 'open' | 'closed' },
  ) => {
    Object.assign(this.pulls.find((p) => p.number === n) as object, patch);
  };
  listPullRequestCommits = async (n: number) => {
    const head = this.pulls.find((p) => p.number === n)?.head ?? '';
    return this.compareCommits(HEAD, this.branches.get(head) ?? HEAD);
  };
  createComment = async (n: number, body: string) => {
    this.comments.push({ n, body });
  };
}

function remediation(name: string, before: string, after: string): Remediation {
  const unifiedDiff = realDiff({ 'package.json': [before, after] });
  return {
    id: `dep-${name}`,
    findingIds: [`f-${name}`],
    remediatorId: 'npm-dependency',
    plan: {
      kind: 'dependency',
      packageName: name,
      lockfilePath: 'package-lock.json',
      projectDir: '',
      from: '1.0.0',
      to: '1.0.1',
      jump: 'patch',
      direct: true,
      style: 'caret',
      advisories: [],
      publishedAt: '2020-01-01T00:00:00Z',
    },
    patch: {
      unifiedDiff,
      sha256: sha256Hex(unifiedDiff),
      changedFiles: ['package.json'],
      changedLines: 2,
      results: { 'package.json': sha256Hex(after) },
    },
    commitMessage: `fix(deps): bump ${name} 1.0.0 -> 1.0.1 (GHSA-x)`,
    verification: [],
    status: 'verified',
  };
}

const input = (scm: FakeScm, remediations: Remediation[]): PublishInput => ({
  scm,
  prNumber: 7,
  headSha: HEAD,
  headRef: 'feature',
  remediations,
  runId: '42',
  engineVersion: '1.0.0',
  title: 'fix(security): remediate 1 finding from #7',
  body: 'body',
  closingComment: 'closing',
});

describe('publishRemediations', () => {
  const one = (): Remediation => remediation('dep', '{"dep":"^1.0.0"}\n', '{"dep":"^1.0.1"}\n');

  it('creates the branch with one trailer-carrying commit per remediation and opens the pull request', async () => {
    const scm = new FakeScm();
    const out = await publishRemediations(input(scm, [one()]));
    expect(out).toMatchObject({
      status: 'created',
      branch: 'remediation-engine/pr-7',
      pullRequest: 100,
    });
    const tip = scm.branches.get('remediation-engine/pr-7') as string;
    expect(out.tipSha).toBe(tip);
    const commit = scm.commits.get(tip);
    expect(commit?.parents).toEqual([HEAD]);
    expect(parseTrailers(commit?.message ?? '')).toMatchObject({
      'Remediation-Run-Id': '42',
      'Remediation-Base-Sha': HEAD,
    });
    expect(scm.pulls[0]).toMatchObject({ head: 'remediation-engine/pr-7', base: 'feature' });
    expect(scm.blobs.get(scm.trees.get(commit?.treeSha ?? '')?.['package.json'] ?? '')).toBe(
      '{"dep":"^1.0.1"}\n',
    );
  });

  it('chains several remediations on top of each other', async () => {
    const scm = new FakeScm();
    scm.files.set('package.json', 'a\nb\nc\n');
    const r1 = remediation('a', 'a\nb\nc\n', 'A\nb\nc\n');
    const r2 = remediation('b', 'A\nb\nc\n', 'A\nB\nc\n');
    await publishRemediations(input(scm, [r1, r2]));
    const tip = scm.commits.get(scm.branches.get('remediation-engine/pr-7') as string);
    expect(scm.blobs.get(scm.trees.get(tip?.treeSha ?? '')?.['package.json'] ?? '')).toBe(
      'A\nB\nc\n',
    );
    const parent = scm.commits.get(tip?.parents[0] as string);
    expect(parent?.parents).toEqual([HEAD]);
  });

  it('does not publish on a stale head', async () => {
    const scm = new FakeScm();
    scm.headSha = 'b'.repeat(40);
    const out = await publishRemediations(input(scm, [one()]));
    expect(out).toMatchObject({ status: 'skipped', code: 'PUBLISH_SKIPPED_STALE_HEAD' });
    expect(scm.branches.size).toBe(0);
    expect(scm.pulls).toHaveLength(0);
  });

  it.each(['closed', 'merged'] as const)(
    'does not publish when the pull request was %s during the run',
    async (state) => {
      const scm = new FakeScm();
      scm.state = state;
      const out = await publishRemediations(input(scm, [one()]));
      expect(out).toMatchObject({ status: 'skipped', code: 'PUBLISH_SKIPPED_PR_CLOSED' });
      expect(scm.branches.size).toBe(0);
      expect(scm.pulls).toHaveLength(0);
    },
  );

  // A2: the original pull request closes while publish writes; its cleanup found nothing yet.
  describe.each(['closed', 'merged'] as const)(
    'closed (%s) while the fixes are written',
    (state) => {
      const closeAfter = (scm: FakeScm, method: 'createBranch' | 'createPullRequest'): void => {
        const original = scm[method] as (...args: never[]) => Promise<unknown>;
        (scm as unknown as Record<string, unknown>)[method] = async (...args: never[]) => {
          const out = await original(...args);
          scm.state = state;
          return out;
        };
      };

      it.each(['createBranch', 'createPullRequest'] as const)(
        'withdraws everything when it closes right after %s',
        async (method) => {
          const scm = new FakeScm();
          closeAfter(scm, method);
          const out = await publishRemediations(input(scm, [one()]));
          expect(out).toMatchObject({ status: 'skipped', code: 'PUBLISH_SKIPPED_PR_CLOSED' });
          expect(scm.branches.size).toBe(0);
          expect(scm.pulls.filter((p) => p.state === 'open')).toHaveLength(0);
          expect(scm.deleted).toEqual(['remediation-engine/pr-7']);
          if (method === 'createPullRequest') {
            expect(scm.comments).toEqual([
              { n: 100, body: 'Closing this pull request because #7 was closed.' },
            ]);
          }
        },
      );

      it('withdraws an updated pull request too', async () => {
        const scm = new FakeScm();
        await publishRemediations(input(scm, [one()]));
        const original = scm.updatePullRequest;
        scm.updatePullRequest = async (n, patch) => {
          await original(n, patch);
          scm.state = state;
        };
        const out = await publishRemediations({ ...input(scm, [one()]), runId: '43' });
        expect(out).toMatchObject({ status: 'skipped', code: 'PUBLISH_SKIPPED_PR_CLOSED' });
        expect(scm.branches.size).toBe(0);
        expect(scm.pulls[0]?.state).toBe('closed');
      });
    },
  );

  it('refuses to publish when the integrity hash of the patched file differs', async () => {
    const scm = new FakeScm();
    const r = one();
    const tampered = {
      ...r,
      patch: { ...r.patch, results: { 'package.json': sha256Hex('other') } },
    };
    await expect(publishRemediations(input(scm, [tampered]))).rejects.toThrow(
      /does not match the verified result/,
    );
    expect(scm.branches.size).toBe(0);
  });

  it('is idempotent: the same run state updates the pull request without moving the branch', async () => {
    const scm = new FakeScm();
    await publishRemediations(input(scm, [one()]));
    const tip = scm.branches.get('remediation-engine/pr-7');
    const again = await publishRemediations(input(scm, [one()]));
    expect(again).toMatchObject({ status: 'unchanged', pullRequest: 100 });
    expect(scm.pulls).toHaveLength(1);
    expect(scm.forceUpdates).toEqual([]);
    expect(scm.branches.get('remediation-engine/pr-7')).toBe(tip);
  });

  it('rebuilds the branch when the analyzed state changes', async () => {
    const scm = new FakeScm();
    await publishRemediations(input(scm, [one()]));
    scm.files.set('package.json', '{"dep":"^1.0.0","x":1}\n');
    scm.trees.set('tree-head', { 'package.json': sha('new') });
    const r = remediation('dep', '{"dep":"^1.0.0","x":1}\n', '{"dep":"^1.0.1","x":1}\n');
    const out = await publishRemediations(input(scm, [r]));
    expect(out.status).toBe('updated');
    expect(scm.forceUpdates).toEqual(['remediation-engine/pr-7']);
    expect(scm.pulls).toHaveLength(1);
  });

  it('never overwrites a branch that carries a manual commit', async () => {
    const scm = new FakeScm();
    await publishRemediations(input(scm, [one()]));
    const tip = scm.branches.get('remediation-engine/pr-7') as string;
    const manual = sha('manual');
    scm.commits.set(manual, {
      message: 'tweak by hand',
      treeSha: 'x',
      parents: [tip],
      authorType: 'User',
    });
    scm.branches.set('remediation-engine/pr-7', manual);
    const out = await publishRemediations(input(scm, [one()]));
    expect(out).toMatchObject({ status: 'skipped', code: 'PUBLISH_SKIPPED_FOREIGN_COMMITS' });
    expect(scm.branches.get('remediation-engine/pr-7')).toBe(manual);
    expect(scm.forceUpdates).toEqual([]);
  });

  it('a human commit that merely copies the trailers is still foreign', async () => {
    const scm = new FakeScm();
    await publishRemediations(input(scm, [one()]));
    const tip = scm.branches.get('remediation-engine/pr-7') as string;
    const forged = sha('forged');
    scm.commits.set(forged, {
      message: `forged\n\nRemediation-Run-Id: 1\nRemediation-Base-Sha: ${HEAD}\n`,
      treeSha: 'x',
      parents: [tip],
      authorType: 'User',
    });
    scm.branches.set('remediation-engine/pr-7', forged);
    const out = await publishRemediations(input(scm, [one()]));
    expect(out.code).toBe('PUBLISH_SKIPPED_FOREIGN_COMMITS');
  });

  it('closes the pull request and deletes the branch when nothing is left to fix', async () => {
    const scm = new FakeScm();
    await publishRemediations(input(scm, [one()]));
    const out = await publishRemediations(input(scm, []));
    expect(out).toMatchObject({ status: 'closed', pullRequest: 100 });
    expect(scm.pulls[0]?.state).toBe('closed');
    expect(scm.deleted).toEqual(['remediation-engine/pr-7']);
    expect(scm.comments[0]?.body).toBe('closing');
    expect((await publishRemediations(input(scm, []))).status).toBe('none');
  });

  it('reports rules or settings that block the branch or the pull request', async () => {
    const scm = new FakeScm();
    scm.failCreateWith = new GitHubApiError(
      'POST',
      '/git/refs',
      422,
      'Repository rule violations found',
    );
    const out = await publishRemediations(input(scm, [one()]));
    expect(out).toMatchObject({ status: 'blocked', code: 'PUBLISH_BLOCKED_BY_RULES' });
    expect(out.detail).toContain('Repository rule violations');
  });
});

describe('publishedFixes (ADR-024)', () => {
  it('reads each fix and its model from the commits, and counts foreign ones', async () => {
    const scm = new FakeScm();
    const dep = remediation('dep', '{"dep":"^1.0.0"}\n', '{"dep":"^1.0.1"}\n');
    const agent = {
      model: 'claude-opus-5-5',
      promptTemplateVersion: 'sqli-parameterize@2',
      contextSha256: 'c'.repeat(64),
      usage: { inputTokens: 1, outputTokens: 1, estimatedCostUsd: 0 },
      rationale: '',
    };
    const sql = {
      ...remediation('sql', '{"dep":"^1.0.1"}\n', '{"dep":"^1.0.2"}\n'),
      findingIds: ['e'.repeat(64), 'd'.repeat(64)],
      commitMessage: 'fix(security): parameterize SQL query in src/a.js',
      agent,
    };
    await publishRemediations(input(scm, [dep, sql]));
    const tip = scm.branches.get('remediation-engine/pr-7') as string;
    scm.commits.set(sha('hand'), {
      message: 'by hand',
      treeSha: 'x',
      parents: [tip],
      authorType: 'User',
    });
    scm.branches.set('remediation-engine/pr-7', sha('hand'));
    const out = await publishedFixes(scm, 100);
    expect(out.foreignCommits).toBe(1);
    expect(out.fixes).toHaveLength(2);
    expect(out.fixes[0]).toMatchObject({ remediatorId: 'npm-dependency' });
    expect(out.fixes[0]).not.toHaveProperty('model');
    expect(out.fixes[1]).toMatchObject({
      remediatorId: 'sqli-parameterize',
      findingIds: ['d'.repeat(64), 'e'.repeat(64)],
      model: 'claude-opus-5-5',
      promptTemplateVersion: 'sqli-parameterize@2',
    });
  });

  it('only takes branches named by the engine', () => {
    expect(originalPullRequest('remediation-engine/pr-12')).toBe(12);
    expect(originalPullRequest('remediation-engine/pr-12x')).toBeUndefined();
    expect(originalPullRequest('remediation-engine/other')).toBeUndefined();
  });
});

describe('cleanupRemediation (S12)', () => {
  it('closes the pull request and deletes the engine branch', async () => {
    const scm = new FakeScm();
    await publishRemediations(
      input(scm, [remediation('dep', '{"dep":"^1.0.0"}\n', '{"dep":"^1.0.1"}\n')]),
    );
    const out = await cleanupRemediation(scm, 7, 'bye');
    expect(out).toMatchObject({ status: 'closed', pullRequest: 100 });
    expect(scm.pulls[0]?.state).toBe('closed');
    expect(scm.branches.size).toBe(0);
  });

  it('keeps a branch with foreign commits', async () => {
    const scm = new FakeScm();
    await publishRemediations(
      input(scm, [remediation('dep', '{"dep":"^1.0.0"}\n', '{"dep":"^1.0.1"}\n')]),
    );
    const tip = scm.branches.get('remediation-engine/pr-7') as string;
    scm.commits.set('m'.repeat(40), {
      message: 'hand',
      treeSha: 'x',
      parents: [tip],
      authorType: 'User',
    });
    scm.branches.set('remediation-engine/pr-7', 'm'.repeat(40));
    const out = await cleanupRemediation(scm, 7, 'bye');
    expect(out.code).toBe('PUBLISH_SKIPPED_FOREIGN_COMMITS');
    expect(scm.branches.size).toBe(1);
    expect(scm.pulls[0]?.state).toBe('closed');
  });

  it('does nothing when there is nothing to clean', async () => {
    expect((await cleanupRemediation(new FakeScm(), 7, 'bye')).status).toBe('none');
  });
});

describe('removeLeftovers (ADR-044)', () => {
  const NOW = Date.parse('2026-12-24T12:00:00Z');
  const LONG_AGO = '2026-12-24T11:00:00Z';
  const sweep = (scm: FakeScm, extra: Partial<LeftoverInput> = {}) => {
    const errors: string[] = [];
    return removeLeftovers({
      scm,
      currentPr: 999,
      closedBefore: new Date(NOW - 10 * 60_000),
      maxLookups: 30,
      start: 0,
      onError: (branch, message) => errors.push(`${branch}: ${message}`),
      ...extra,
    }).then((removed) => ({ removed, errors }));
  };
  /** The fixes of each pull request are published, and it was closed at `closedAt`. */
  async function leftBehind(numbers: number[], closedAt = LONG_AGO): Promise<FakeScm> {
    const scm = new FakeScm();
    for (const prNumber of numbers) {
      const fix = remediation('dep', '{"dep":"^1.0.0"}\n', '{"dep":"^1.0.1"}\n');
      await publishRemediations({ ...input(scm, [fix]), prNumber });
    }
    for (const n of numbers) scm.closedAt.set(n, closedAt);
    return scm;
  }
  const untouched = (scm: FakeScm, pulls = 1): void => {
    expect(scm.deleted).toEqual([]);
    expect(scm.comments).toEqual([]);
    expect(scm.pulls.filter((p) => p.state === 'open')).toHaveLength(pulls);
  };

  it('closes the remediation pull request of a closed one and deletes its branch', async () => {
    const scm = await leftBehind([7]);
    expect(await sweep(scm)).toEqual({
      removed: [{ originalPullRequest: 7, pullRequest: 100, branchDeleted: true }],
      errors: [],
    });
    expect(scm.pulls[0]?.state).toBe('closed');
    expect(scm.comments).toEqual([
      { n: 100, body: 'Closing this pull request because #7 was closed.' },
    ]);
    expect(scm.branches.size).toBe(0);
  });

  it('deletes a branch whose pull request is no longer open', async () => {
    const scm = await leftBehind([7]);
    Object.assign(scm.pulls[0] as object, { state: 'closed' });
    expect((await sweep(scm)).removed).toEqual([{ originalPullRequest: 7, branchDeleted: true }]);
    expect(scm.comments).toEqual([]);
  });

  it('leaves the fixes of an open pull request', async () => {
    const scm = await leftBehind([7]);
    scm.closedAt.clear();
    expect((await sweep(scm)).removed).toEqual([]);
    untouched(scm);
  });

  it('leaves the pull request of this run, even if it was closed', async () => {
    const scm = await leftBehind([7]);
    expect((await sweep(scm, { currentPr: 7 })).removed).toEqual([]);
    untouched(scm);
  });

  it('waits for the cleanup of a pull request closed a moment ago', async () => {
    const scm = await leftBehind([7], '2026-12-24T11:50:00Z');
    expect((await sweep(scm)).removed).toEqual([]);
    untouched(scm);
    scm.closedAt.set(7, '2026-12-24T11:49:59Z');
    expect((await sweep(scm)).removed).toHaveLength(1);
  });

  it('leaves everything when a person added a commit', async () => {
    const scm = await leftBehind([7]);
    const tip = scm.branches.get('remediation-engine/pr-7') as string;
    scm.commits.set('m'.repeat(40), {
      message: 'hand',
      treeSha: 'x',
      parents: [tip],
      authorType: 'User',
    });
    scm.branches.set('remediation-engine/pr-7', 'm'.repeat(40));
    expect((await sweep(scm)).removed).toEqual([]);
    untouched(scm);
  });

  it('leaves everything when a person pointed the pull request at another branch', async () => {
    const scm = await leftBehind([7]);
    Object.assign(scm.pulls[0] as object, { base: 'main' });
    expect((await sweep(scm)).removed).toEqual([]);
    untouched(scm);
  });

  it('only looks at branches named by the engine', async () => {
    const scm = await leftBehind([7]);
    const tip = scm.branches.get('remediation-engine/pr-7') as string;
    scm.branches.clear();
    for (const b of ['pr-7-copy', 'pr-07', 'pr-', 'other']) {
      scm.branches.set(`remediation-engine/${b}`, tip);
    }
    expect((await sweep(scm)).removed).toEqual([]);
    untouched(scm);
  });

  it('says so when a rule of the repository keeps the branch, and only the first time', async () => {
    const scm = await leftBehind([7]);
    scm.deleteBranch = async () => undefined;
    expect((await sweep(scm)).removed).toEqual([
      { originalPullRequest: 7, pullRequest: 100, branchDeleted: false },
    ]);
    expect((await sweep(scm)).removed).toEqual([]);
  });

  it('goes on after an error, and stops at the limit of requests', async () => {
    const scm = await leftBehind([7, 8]);
    const lookUp = scm.getPullRequest;
    let error: Error = new Error('boom');
    scm.getPullRequest = async (n) => {
      if (n === 7) throw error;
      return lookUp(n);
    };
    const first = await sweep(scm);
    expect(first.errors).toEqual(['remediation-engine/pr-7: boom']);
    expect(first.removed.map((r) => r.originalPullRequest)).toEqual([8]);

    const limited = await leftBehind([7, 8]);
    error = new RequestLimitError();
    limited.getPullRequest = scm.getPullRequest;
    expect((await sweep(limited)).removed).toEqual([]);
    expect(limited.branches.size).toBe(2);
  });

  it('takes turns when there are more branches than it may look up', async () => {
    const numbers = [1, 2, 3, 4, 5];
    const turn = async (start: number) =>
      (await sweep(await leftBehind(numbers), { maxLookups: 2, start })).removed.map(
        (r) => r.originalPullRequest,
      );
    expect(await turn(0)).toEqual([1, 2]);
    expect(await turn(14)).toEqual([5, 1]);
    const scm = await leftBehind(numbers);
    await sweep(scm, { maxLookups: 2, start: 3 });
    expect([...scm.branches.keys()]).toEqual([1, 2, 3].map(remediationBranch));
  });
});
