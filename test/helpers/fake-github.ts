import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DependencyPlan, Remediation, SqliPlan } from '../../src/domain/index.ts';
import { commitMessageWithTrailers } from '../../src/publication/index.ts';
import { commitMessage, sqliCommitMessage } from '../../src/remediation/index.ts';
import { sha256Hex } from '../../src/shared/index.ts';

type Files = Record<string, string | null>;
export type MergeMethod = 'squash' | 'merge' | 'rebase';

interface Pull {
  readonly number: number;
  readonly base: string;
  readonly branch: string;
  state: 'open' | 'closed';
  commits: string[];
  mergeSha: string | null;
}

/** The original pull request of every scenario, and the branch it wants to merge. */
export const ORIGINAL = 7;
export const FEATURE = 'feature';

/**
 * GitHub's API over a real git repository, as far as the cleanup job uses it. Merges, reverts and
 * force-pushes are those of git, so the tests do not assume what they leave behind.
 */
export class FakeGitHub {
  readonly dir = mkdtempSync(join(tmpdir(), 're-github-'));
  readonly pulls: Pull[] = [];
  readonly calls: string[] = [];
  /** Answers instead of the API when it returns something. */
  intercept: (method: string, path: string) => Response | undefined = () => undefined;

  constructor(files: Files) {
    this.git('init', '-q', '-b', FEATURE);
    this.push(files, 'feat: start');
  }

  git(...args: string[]): string {
    return execFileSync('git', args, {
      cwd: this.dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'person',
        GIT_AUTHOR_EMAIL: 'person@users.noreply.github.com',
        GIT_COMMITTER_NAME: 'person',
        GIT_COMMITTER_EMAIL: 'person@users.noreply.github.com',
      },
    }).trim();
  }

  get head(): string {
    return this.git('rev-parse', FEATURE);
  }

  /** Commits `files` (`null` deletes) on the current branch. */
  push(files: Files, message = 'chore: work', author?: string): string {
    for (const [path, text] of Object.entries(files)) {
      const file = join(this.dir, path);
      if (text === null) rmSync(file);
      else {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
      }
    }
    this.git('add', '-A');
    this.git(
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      message,
      ...(author ? ['--author', author] : []),
    );
    return this.git('rev-parse', 'HEAD');
  }

  /** Opens a remediation pull request with one engine commit per fix, and leaves it open. */
  openFix(fixes: readonly { files: Files; plan: DependencyPlan | SqliPlan }[]): Pull {
    const branch = `remediation-engine/pr-${ORIGINAL}`;
    this.git('checkout', '-q', '-B', branch, FEATURE);
    const base = this.head;
    const commits = fixes.map(({ files, plan }, i) =>
      this.push(
        files,
        engineMessage(plan, base, i),
        'engine <engine[bot]@users.noreply.github.com>',
      ),
    );
    this.git('checkout', '-q', FEATURE);
    const pull: Pull = {
      number: 100 + this.pulls.length,
      base: FEATURE,
      branch,
      state: 'open',
      commits,
      mergeSha: null,
    };
    this.pulls.push(pull);
    return pull;
  }

  /** A person adds a commit to the remediation pull request. */
  amendFix(pull: Pull, files: Files): void {
    this.git('checkout', '-q', pull.branch);
    pull.commits.push(this.push(files, 'fix: my own touch'));
    this.git('checkout', '-q', FEATURE);
  }

  merge(pull: Pull, method: MergeMethod = 'squash'): void {
    const tip = pull.commits.at(-1) as string;
    if (method === 'merge') this.git('merge', '-q', '--no-ff', '-m', 'Merge pull request', tip);
    else if (method === 'squash') {
      this.git('merge', '-q', '--squash', tip);
      // The message of the squash is the title only: the trailers are lost.
      this.git('commit', '-q', '-m', `fix: security fixes (#${pull.number})`);
    } else {
      this.git('commit', '-q', '--allow-empty', '-m', 'chore: something in between');
      this.git('cherry-pick', ...pull.commits);
    }
    pull.state = 'closed';
    pull.mergeSha = this.head;
    this.git('branch', '-q', '-D', pull.branch);
  }

  readonly fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const { pathname, searchParams } = new URL(String(url));
    const path = decodeURIComponent(pathname).replace('/repos/o/r', '');
    this.calls.push(`${method} ${path}`);
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    const custom = this.intercept(method, path);
    if (custom) return custom;
    const notFound = () => json({ message: 'Not Found' }, 404);
    const tryGit = (...args: string[]): string | undefined => {
      try {
        return this.git(...args);
      } catch {
        return undefined;
      }
    };

    const patch = /^\/pulls\/(\d+)$/.exec(path);
    if (method === 'PATCH' && patch) {
      const pull = this.pulls.find((p) => p.number === Number(patch[1]));
      if (pull) pull.state = 'closed';
      return json({});
    }
    const ref = /^\/git\/refs?\/heads\/(.+)$/.exec(path);
    if (ref) {
      const sha = tryGit('rev-parse', '--verify', `refs/heads/${ref[1]}`);
      if (!sha) return notFound();
      if (method === 'DELETE') this.git('branch', '-q', '-D', ref[1] as string);
      return method === 'DELETE' ? new Response(null, { status: 204 }) : json({ object: { sha } });
    }
    if (method !== 'GET') return json({});
    if (path === '/pulls') {
      const branch = searchParams.get('head')?.replace('o:', '');
      return json(
        this.pulls
          .filter((p) => p.branch === branch && p.state === searchParams.get('state'))
          .reverse()
          .map((p) => ({
            number: p.number,
            html_url: 'u',
            base: { ref: p.base },
            merged_at: p.mergeSha && '2026-12-23T00:00:00Z',
            merge_commit_sha: p.mergeSha,
          })),
      );
    }
    const apiCommit = (sha: string) => this.apiCommit(sha);
    const commits = /^\/pulls\/(\d+)\/commits$/.exec(path);
    if (commits) {
      const pull = this.pulls.find((p) => p.number === Number(commits[1]));
      return json((pull?.commits ?? []).map(apiCommit));
    }
    const commit = /^\/git\/commits\/(\w+)$/.exec(path)?.[1];
    if (commit) {
      const { sha, parents, commit: c } = apiCommit(commit);
      return json({ sha, parents, message: c.message, tree: { sha: 't' } });
    }
    const compare = /^\/compare\/(\w+)\.\.\.(\w+)$/.exec(path);
    if (compare) {
      const [, base, head] = compare as unknown as [string, string, string];
      const common = this.git('merge-base', base, head);
      return json({
        status:
          base === head
            ? 'identical'
            : common === head
              ? 'behind'
              : common === base
                ? 'ahead'
                : 'diverged',
        commits: this.git('rev-list', '--reverse', `${base}..${head}`)
          .split('\n')
          .filter((s) => s !== '')
          .map(apiCommit),
      });
    }
    const contents = /^\/contents\/(.+)$/.exec(path)?.[1];
    if (contents) {
      const object = this.object(`${searchParams.get('ref')}:${contents}`);
      if (!object) return notFound();
      if (object.type === 'tree') return json([]);
      const { sha, size, content } = object;
      // Like GitHub, content over 1 MB is only served by the blob API.
      return json({
        type: 'file',
        sha,
        size,
        ...(size > 1024 * 1024
          ? { content: '', encoding: 'none' }
          : { content, encoding: 'base64' }),
      });
    }
    const blob = /^\/git\/blobs\/(\w+)$/.exec(path)?.[1];
    if (blob) return json({ content: this.object(blob)?.content, encoding: 'base64' });
    return notFound();
  }) as unknown as typeof fetch;

  private readonly commitCache = new Map<string, ReturnType<FakeGitHub['readCommit']>>();
  private apiCommit(sha: string) {
    const commit = this.commitCache.get(sha) ?? this.readCommit(sha);
    this.commitCache.set(sha, commit);
    return commit;
  }
  private readCommit(sha: string) {
    const [parents = '', email = '', message = ''] = this.git(
      'log',
      '-1',
      '--format=%P%x00%ae%x00%B',
      sha,
    ).split('\0');
    return {
      sha,
      parents: parents.split(' ').map((p) => ({ sha: p })),
      commit: { message },
      author: { login: 'x', type: email.includes('[bot]') ? 'Bot' : 'User' },
    };
  }

  /** A git object by any name of it, with its content in base64. */
  private object(name: string) {
    const out = execFileSync('git', ['cat-file', '--batch'], {
      cwd: this.dir,
      input: `${name}\n`,
      maxBuffer: 64 * 1024 * 1024,
    });
    const end = out.indexOf('\n');
    const [, sha, type, size] =
      /^(\w{40}) (\w+) (\d+)$/.exec(out.subarray(0, end).toString()) ?? [];
    if (!sha) return undefined;
    const content = out.subarray(end + 1, end + 1 + Number(size)).toString('base64');
    return { sha, type, size: Number(size), content };
  }
}

function engineMessage(plan: DependencyPlan | SqliPlan, baseSha: string, index: number): string {
  const remediation = {
    commitMessage: plan.kind === 'sqli' ? sqliCommitMessage(plan) : commitMessage(plan),
    findingIds: [sha256Hex(`${JSON.stringify(plan)}${index}`)],
    ...(plan.kind === 'sqli'
      ? { agent: { model: 'claude-opus-5-6', promptTemplateVersion: 'sqli-parameterize@3.1' } }
      : {}),
  } as unknown as Remediation;
  return commitMessageWithTrailers(remediation, { runId: '42', baseSha, engineVersion: '1.3.0' });
}
