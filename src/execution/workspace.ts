import { EngineError } from '../shared/index.ts';
import type { ToolRunner } from './tool-runner.ts';

const GIT_TIMEOUT_MS = 120_000;

/** Git operations on a checkout (docs §12 `Workspace`). Never writes outside its directories. */
export class Workspace {
  readonly dir: string;
  private readonly runner: ToolRunner;

  constructor(dir: string, runner: ToolRunner) {
    this.dir = dir;
    this.runner = runner;
  }

  private async git(args: string[], cwd = this.dir): Promise<string> {
    const res = await this.runner.run({
      command: 'git',
      args,
      cwd,
      timeoutMs: GIT_TIMEOUT_MS,
      maxOutputBytes: 16 * 1024 * 1024,
    });
    if (res.exitCode !== 0) {
      throw new EngineError(
        'INTERNAL_ERROR',
        `git ${args[0] ?? ''} failed: ${res.stderr.trim().split('\n')[0] ?? ''}`,
      );
    }
    return res.stdout;
  }

  async mergeBase(a: string, b: string): Promise<string> {
    return (await this.git(['merge-base', a, b])).trim();
  }

  async commitExists(sha: string): Promise<boolean> {
    const res = await this.runner.run({
      command: 'git',
      args: ['cat-file', '-e', `${sha}^{commit}`],
      cwd: this.dir,
      timeoutMs: GIT_TIMEOUT_MS,
    });
    return res.exitCode === 0;
  }

  /** Detached worktree of `sha` at `path`, so that two revisions can be analyzed side by side. */
  async addWorktree(path: string, sha: string): Promise<Workspace> {
    await this.git(['worktree', 'add', '--detach', '--force', path, sha]);
    return new Workspace(path, this.runner);
  }

  async removeWorktree(path: string): Promise<void> {
    await this.git(['worktree', 'remove', '--force', path]);
  }

  /** Content of `path` at `sha`, or `null` when the file does not exist there. */
  async showFile(sha: string, path: string): Promise<string | null> {
    const res = await this.runner.run({
      command: 'git',
      args: ['show', `${sha}:${path}`],
      cwd: this.dir,
      timeoutMs: GIT_TIMEOUT_MS,
      maxOutputBytes: 16 * 1024 * 1024,
    });
    return res.exitCode === 0 ? res.stdout : null;
  }

  /** Tracked files matching the given pathspecs. */
  async listFiles(...pathspecs: string[]): Promise<string[]> {
    const out = await this.git(['ls-files', '-z', '--', ...pathspecs]);
    return out.split('\0').filter((p) => p.length > 0);
  }

  /** Same as `git` but returns the raw result so that callers can interpret exit codes. */
  private async gitRaw(args: string[], stdin?: string, cwd = this.dir) {
    return this.runner.run({
      command: 'git',
      args,
      cwd,
      timeoutMs: GIT_TIMEOUT_MS,
      maxOutputBytes: 16 * 1024 * 1024,
      ...(stdin === undefined ? {} : { stdin }),
    });
  }

  /**
   * Applies a unified diff to the working tree. With `check` only verifies that it applies cleanly.
   * Returns `null` on success or git's first error line.
   */
  async applyPatch(unifiedDiff: string, check = false): Promise<string | null> {
    const res = await this.gitRaw(
      ['apply', '--whitespace=nowarn', ...(check ? ['--check'] : []), '-'],
      unifiedDiff,
    );
    return res.exitCode === 0 ? null : (res.stderr.trim().split('\n')[0] ?? 'git apply failed');
  }

  /** Stages everything and commits with a fixed local identity (scratch worktrees only). */
  async commitAll(message: string): Promise<string> {
    await this.git(['add', '-A']);
    await this.git([
      '-c',
      'user.name=remediation-engine',
      '-c',
      'user.email=remediation-engine@users.noreply.github.com',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--no-verify',
      '--allow-empty-message',
      '-q',
      '-m',
      message,
    ]);
    return (await this.git(['rev-parse', 'HEAD'])).trim();
  }

  /** Unified diff of the working tree against `HEAD`, or between two revisions when given. */
  async diff(from?: string, to?: string): Promise<string> {
    return this.git([
      '-c',
      'core.quotepath=off',
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-renames',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      ...(from && to ? [from, to] : from ? [from] : []),
    ]);
  }

  /** Discards uncommitted changes (scratch worktrees only). */
  async reset(): Promise<void> {
    await this.git(['reset', '--hard', '-q']);
    await this.git(['clean', '-fdq']);
  }

  /** Removes the last commit and its changes (scratch worktrees only). */
  async dropLastCommit(): Promise<void> {
    await this.git(['reset', '--hard', '-q', 'HEAD~1']);
  }

  async hasChanges(): Promise<boolean> {
    return (await this.git(['status', '--porcelain'])).trim() !== '';
  }
}
