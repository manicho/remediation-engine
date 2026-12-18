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
}
