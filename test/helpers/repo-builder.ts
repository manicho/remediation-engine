import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const FIXTURES = join(import.meta.dirname, '../fixtures/repos');
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@users.noreply.github.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@users.noreply.github.com',
};

export interface BuiltRepo {
  readonly dir: string;
  readonly baseSha: string;
  readonly headSha: string;
  /** Random secret written into `*.tpl` files, so no secret is ever committed to this project. */
  readonly token: string;
  readonly artifactDir: string;
  /** Environment the Actions runner would give `analyze`/`publish`. */
  env(extra?: Record<string, string>): NodeJS.ProcessEnv;
}

export interface BuildOptions {
  /** The value written in place of `__TOKEN__`; a random high-entropy one by default. */
  readonly token?: string;
  readonly baseFiles?: Record<string, string>;
  readonly headFiles?: Record<string, string>;
  readonly pullRequest?: Partial<{
    draft: boolean;
    labels: string[];
    author: string;
    headRepository: string;
    headRef: string;
  }>;
}

export function lockWith(packages: Record<string, string>): {
  'package.json': string;
  'package-lock.json': string;
} {
  const lockPackages: Record<string, unknown> = {
    '': { name: 'fixture', version: '1.0.0', dependencies: packages },
  };
  for (const [name, version] of Object.entries(packages)) {
    lockPackages[`node_modules/${name}`] = {
      version,
      resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
    };
  }
  return {
    'package.json': JSON.stringify(
      { name: 'fixture', version: '1.0.0', private: true, dependencies: packages },
      null,
      2,
    ),
    'package-lock.json': JSON.stringify(
      {
        name: 'fixture',
        version: '1.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: lockPackages,
      },
      null,
      2,
    ),
  };
}

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, env: GIT_ENV, encoding: 'utf8' }).trim();
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/** Shannon entropy in bits per character. */
function entropy(value: string): number {
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) h -= (n / value.length) * Math.log2(n / value.length);
  return h;
}

/** gitleaks generic rules ignore low-entropy values, so retry until the token is detectable. */
function highEntropyToken(): string {
  for (;;) {
    const candidate = randomBytes(24).toString('base64url');
    if (entropy(candidate) >= 4.5) return candidate;
  }
}

/** Replaces `__TOKEN__` in `*.tpl` files and renames them (a random high-entropy value). */
function materializeTemplates(dir: string, token: string): void {
  const walk = (d: string): void => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith('.tpl')) {
        writeFileSync(p, readFileSync(p, 'utf8').replaceAll('__TOKEN__', token));
        renameSync(p, p.slice(0, -4));
      }
    }
  };
  walk(dir);
}

/** Builds a git repository with a `main` commit (base) and a `feature` commit (pull request head). */
export function buildRepo(fixture: string, options: BuildOptions = {}): BuiltRepo {
  const root = mkdtempSync(join(tmpdir(), `re-${fixture}-`));
  const dir = join(root, 'repo');
  mkdirSync(dir);
  const token = options.token ?? highEntropyToken();

  git(dir, 'init', '-q', '-b', 'main');
  cpSync(join(FIXTURES, fixture, 'base'), dir, { recursive: true });
  writeFiles(dir, options.baseFiles ?? {});
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  const baseSha = git(dir, 'rev-parse', 'HEAD');

  git(dir, 'checkout', '-q', '-b', options.pullRequest?.headRef ?? 'feature');
  if (existsSync(join(FIXTURES, fixture, 'head'))) {
    cpSync(join(FIXTURES, fixture, 'head'), dir, { recursive: true });
  }
  writeFiles(dir, options.headFiles ?? {});
  materializeTemplates(dir, token);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'feature');
  const headSha = git(dir, 'rev-parse', 'HEAD');

  const pr = options.pullRequest ?? {};
  const event = {
    pull_request: {
      number: 7,
      draft: pr.draft ?? false,
      user: { login: pr.author ?? 'alice' },
      labels: (pr.labels ?? []).map((name) => ({ name })),
      head: {
        sha: headSha,
        ref: pr.headRef ?? 'feature',
        repo: { full_name: pr.headRepository ?? 'o/r' },
      },
      base: { sha: baseSha, ref: 'main' },
    },
  };
  const eventPath = join(root, 'event.json');
  writeFileSync(eventPath, JSON.stringify(event));
  const artifactDir = join(root, 'artifacts');
  const summaryPath = join(root, 'summary.md');
  writeFileSync(summaryPath, '');

  return {
    dir,
    baseSha,
    headSha,
    token,
    artifactDir,
    env: (extra = {}) => ({
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? '',
      INPUT_MODE: 'analyze',
      'INPUT_TARGET-DIR': dir,
      'INPUT_ARTIFACT-DIR': artifactDir,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_RUN_ID: '1',
      GITHUB_STEP_SUMMARY: summaryPath,
      GITHUB_OUTPUT: join(root, 'output.txt'),
      RUNNER_TEMP: root,
      ...extra,
    }),
  };
}

/**
 * A real `package.json` and `package-lock.json` for the given dependencies, resolved by npm without
 * installing anything. `before` pins the registry view to a date so that old, vulnerable versions
 * resolve the way they did then.
 */
export function npmProject(
  dependencies: Record<string, string>,
  before: string,
  extra: { scripts?: Record<string, string>; devDependencies?: Record<string, string> } = {},
): { 'package.json': string; 'package-lock.json': string } {
  const dir = mkdtempSync(join(tmpdir(), 're-npm-'));
  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b))), ...extra }, null, 2)}\n`,
  );
  execFileSync(
    'npm',
    [
      'install',
      '--package-lock-only',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      `--before=${before}`,
      '--registry=https://registry.npmjs.org/',
    ],
    { cwd: dir, stdio: 'pipe' },
  );
  return {
    'package.json': readFileSync(join(dir, 'package.json'), 'utf8'),
    'package-lock.json': readFileSync(join(dir, 'package-lock.json'), 'utf8'),
  };
}
