import { randomUUID } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolCommand, ToolResult, ToolRunner } from './tool-runner.ts';

/**
 * Flags of every npm call of a trusted job. `--ignore-scripts` is not enough: a git dependency makes
 * npm run the program the `git` setting names, and npm itself inside the cloned repository.
 * Without workspaces, only the `.npmrc` next to the manifest is read.
 */
const TRUSTED_FLAGS = [
  '--ignore-scripts',
  '--allow-git=none',
  '--workspaces=false',
  '--no-audit',
  '--no-fund',
  '--no-update-notifier',
];

/** The only lines of a project's `.npmrc` that are kept: how versions resolve, and from where. */
const SAFE_SETTING =
  /^\s*(?:(?:legacy-peer-deps|strict-peer-deps|install-links|prefer-dedupe)\s*=\s*(?:true|false)|@[\w.-]+:registry\s*=\s*https:\/\/[^\s$"']+)\s*$/;

export function safeNpmrc(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => SAFE_SETTING.test(line))
    .map((line) => `${line}\n`)
    .join('');
}

/**
 * Days of `min-release-age` in a project's `.npmrc`, read the way npm does: the last value wins and
 * a section ends the settings. Only the number is taken and npm never sees the line, so the file
 * stays as harmless as `safeNpmrc` leaves it. `undefined` when there is no usable value.
 */
export function npmrcMinReleaseAgeDays(text: string): number | undefined {
  let days: number | undefined;
  for (const line of text.split(/[\r\n]+/)) {
    if (/^\[[^\]]*\]\s*$/.test(line)) break;
    const value = /^\s*(["']?)min-release-age\1\s*=\s*(["']?)([^\s"';#]+)\2\s*(?:[;#].*)?$/.exec(
      line,
    )?.[3];
    const n = Number(value);
    if (value !== undefined && Number.isFinite(n) && n >= 0) days = n;
  }
  return days;
}

/** `npmrcMinReleaseAgeDays` of the `.npmrc` next to a manifest, the only one npm reads. */
export async function projectMinReleaseAgeDays(projectDir: string): Promise<number | undefined> {
  const text = await readFile(join(projectDir, '.npmrc'), 'utf8').catch(() => '');
  return npmrcMinReleaseAgeDays(text);
}

/**
 * Runs npm on a project of the pull request from a job that must execute none of its code. The
 * project's `.npmrc` can name programs for npm to run, so it is set aside meanwhile (ADR-027).
 */
export async function runNpm(
  runner: ToolRunner,
  projectDir: string,
  args: readonly string[],
  limits: Pick<ToolCommand, 'timeoutMs' | 'maxOutputBytes'>,
): Promise<ToolResult> {
  const npmrc = join(projectDir, '.npmrc');
  const aside = `${npmrc}.${randomUUID()}`;
  const exists = await lstat(npmrc).then(
    () => true,
    () => false,
  );
  // Renaming moves a symbolic link itself, never the file it points to.
  if (exists) await rename(npmrc, aside);
  try {
    if (exists) {
      const text = await readFile(aside, 'utf8').catch(() => '');
      await writeFile(npmrc, safeNpmrc(text), { flag: 'wx' });
    }
    return await runner.run({
      command: 'npm',
      args: [...args, ...TRUSTED_FLAGS],
      cwd: projectDir,
      ...limits,
    });
  } finally {
    if (exists) {
      await rm(npmrc, { force: true });
      await rename(aside, npmrc);
    }
  }
}
