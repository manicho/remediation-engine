import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  npmrcMinReleaseAgeDays,
  projectMinReleaseAgeDays,
  runNpm,
  safeNpmrc,
} from '../../src/execution/index.ts';
import type { ToolCommand, ToolResult } from '../../src/execution/index.ts';

const OK: ToolResult = {
  exitCode: 0,
  stdout: '',
  stderr: '',
  timedOut: false,
  truncated: false,
  durationMs: 1,
};
const LIMITS = { timeoutMs: 1000 };

/** Runs npm with a runner that records the `.npmrc` npm would read. */
async function npmIn(dir: string, fail = false) {
  let call: ToolCommand | undefined;
  let seen: string | undefined;
  const runner = {
    run: async (cmd: ToolCommand) => {
      call = cmd;
      const path = join(dir, '.npmrc');
      seen = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
      if (fail) throw new Error('spawn failed');
      return OK;
    },
  };
  const out = await runNpm(runner, dir, ['ls'], LIMITS).catch((e: Error) => e.message);
  return { out, call, seen };
}

describe('npm on a project of the pull request (ADR-027)', () => {
  it('always refuses scripts and git dependencies, last on the command line', async () => {
    const { call } = await npmIn(mkdtempSync(join(tmpdir(), 're-npm-')));
    expect(call?.command).toBe('npm');
    expect(call?.args[0]).toBe('ls');
    for (const flag of ['--ignore-scripts', '--allow-git=none', '--workspaces=false']) {
      expect(call?.args).toContain(flag);
    }
  });

  it.each([false, true])('sets the .npmrc aside and restores it (npm fails: %s)', async (fail) => {
    const dir = mkdtempSync(join(tmpdir(), 're-npm-'));
    const text = 'git=./evil.sh\nlegacy-peer-deps=true\n';
    writeFileSync(join(dir, '.npmrc'), text);
    const { seen, out } = await npmIn(dir, fail);
    expect(seen).toBe('legacy-peer-deps=true\n');
    expect(out).toEqual(fail ? 'spawn failed' : OK);
    expect(readFileSync(join(dir, '.npmrc'), 'utf8')).toBe(text);
    expect(readdirSync(dir)).toEqual(['.npmrc']);
  });

  it('does not write through a symbolic link', async () => {
    const dir = mkdtempSync(join(tmpdir(), 're-npm-'));
    const target = join(mkdtempSync(join(tmpdir(), 're-npm-')), 'target');
    writeFileSync(target, 'git=./evil.sh\n');
    symlinkSync(target, join(dir, '.npmrc'));
    expect((await npmIn(dir)).seen).toBe('');
    expect(readFileSync(target, 'utf8')).toBe('git=./evil.sh\n');
    expect(lstatSync(join(dir, '.npmrc')).isSymbolicLink()).toBe(true);
  });

  it('keeps only settings that cannot name a program, a path or a variable', () => {
    const kept = ['legacy-peer-deps = true', '@corp:registry=https://npm.corp.example/'];
    const dropped = [
      'git=./evil.sh',
      '"git"=./evil.sh',
      'allow-git=all',
      'ignore-scripts=false',
      'script-shell=./evil.sh',
      'node-options=--require ./evil.js',
      'cache=./cache',
      'userconfig=./other',
      'registry=https://evil.example/',
      '@corp:registry=http://npm.corp.example/',
      '@corp:registry=https://${TOKEN}.example/',
      '//npm.corp.example/:_authToken=x',
      'legacy-peer-deps=./evil.sh',
      'min-release-age=0',
      'min-release-age-exclude[]=*',
    ];
    expect(safeNpmrc([...kept, ...dropped].join('\r\n'))).toBe(`${kept.join('\n')}\n`);
  });
});

describe("min-release-age in the project's .npmrc (ADR-047)", () => {
  // Each expected value is what `npm config get min-release-age` says with npm 12.0.2.
  it.each([
    ['min-release-age=7', 7],
    ['  min-release-age = 7  ', 7],
    ['min-release-age="7"', 7],
    ["'min-release-age'='7'", 7],
    ['min-release-age=7 # days', 7],
    ['min-release-age=7;days', 7],
    ['min-release-age=7.5', 7.5],
    ['min-release-age=0', 0],
    ['save-exact=true\r\nmin-release-age=7\r\n', 7],
    ['min-release-age=7\nmin-release-age=2', 2],
    ['min-release-age=2\nmin-release-age=7', 7],
  ])('reads %j', (text, days) => {
    expect(npmrcMinReleaseAgeDays(text)).toBe(days);
  });

  it.each([
    '',
    'min-release-age',
    'min-release-age=',
    'min-release-age=soon',
    'min-release-age=7 days',
    'min-release-age=-5',
    'min-release-age=1e999',
    'min-release-age=${DAYS}',
    '# min-release-age=7',
    ';min-release-age=7',
    'x-min-release-age=7',
    'min-release-age-exclude[]=7',
    '[section]\nmin-release-age=7',
  ])('finds no usable value in %j', (text) => {
    expect(npmrcMinReleaseAgeDays(text)).toBeUndefined();
  });

  it('reads the file next to the manifest, if there is one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 're-npm-'));
    expect(await projectMinReleaseAgeDays(dir)).toBeUndefined();
    writeFileSync(join(dir, '.npmrc'), 'min-release-age=14\n');
    expect(await projectMinReleaseAgeDays(dir)).toBe(14);
  });
});
