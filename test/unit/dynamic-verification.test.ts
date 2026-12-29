import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ARTIFACT_FILES, writeArtifact } from '../../src/audit/index.ts';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import type { DynamicCheck, ProjectChecks, Remediation } from '../../src/domain/index.ts';
import { ProcessToolRunner } from '../../src/execution/index.ts';
import type { ToolCommand, Workspace } from '../../src/execution/index.ts';
import { main } from '../../src/main.ts';
import { createLogger, schemaErrors } from '../../src/shared/index.ts';
import {
  applyDynamicRules,
  projectNodeVersion,
  quoteUntrusted,
  verifyDynamic,
} from '../../src/verification/index.ts';
import { analysis } from '../helpers/records.ts';

const remediation = (name: string, jump: 'patch' | 'minor', projectDir = ''): Remediation => ({
  id: name,
  findingIds: [name],
  remediatorId: 'npm-dependency',
  plan: {
    kind: 'dependency',
    packageName: name,
    lockfilePath: 'package-lock.json',
    projectDir,
    from: '1.0.0',
    to: '1.0.1',
    jump,
    direct: true,
    style: 'caret',
    advisories: [],
    publishedAt: '2026-01-01T00:00:00Z',
  },
  patch: { unifiedDiff: '', sha256: 'a'.repeat(64), changedFiles: [], changedLines: 0 },
  commitMessage: 'fix(deps): x',
  verification: [
    {
      checkId: 'V1',
      remediationId: name,
      status: 'Passed',
      reasonCode: 'OK',
      mandatory: true,
      evidence: { summary: '', durationMs: 0 },
      executedIn: 'trusted-static',
    },
  ],
  status: 'verified',
});

const checks = (
  v8: [DynamicCheck['status'], DynamicCheck['reasonCode']],
  v10: [DynamicCheck['status'], DynamicCheck['reasonCode']],
): DynamicCheck[] => [
  { checkId: 'V8', status: v8[0], reasonCode: v8[1], durationMs: 1 },
  { checkId: 'V9', status: 'Not Applicable', reasonCode: 'NO_TSCONFIG', durationMs: 0 },
  { checkId: 'V10', status: v10[0], reasonCode: v10[1], durationMs: 1 },
];

/** The checkout a command runs in: with the fixes, without them, or with them again. */
type Pass = 'patched' | 'baseline' | 'retry' | 'patched alone' | 'baseline alone' | 'retry alone';

const dynamicResults = (results: readonly DynamicCheck[]) => ({
  schemaVersion: '1.0.0',
  headSha: 'a'.repeat(40),
  combinedPatchSha256: 'b'.repeat(64),
  projects: [{ checks: results }],
});

const verdicts = (rs: readonly Remediation[]) => rs.map((r) => r.discardCode ?? r.status);
const set = [remediation('a', 'patch'), remediation('b', 'minor')];

describe('Rule R', () => {
  it('keeps everything when build and tests pass, recording V8 and V10 on the minor step', () => {
    const out = applyDynamicRules(set, [{ checks: checks(['Passed', 'OK'], ['Passed', 'OK']) }]);
    expect(verdicts(out.remediations)).toEqual(['verified', 'verified']);
    expect(out.remediations[1]?.verification.map((v) => v.checkId)).toEqual(['V1', 'V8', 'V10']);
  });

  it.each(['REGRESSION', 'TIMEOUT'] as const)('discards all on a blocking %s', (reason) => {
    const out = applyDynamicRules(set, [{ checks: checks(['Passed', 'OK'], ['Failed', reason]) }]);
    expect(verdicts(out.remediations)).toEqual([
      'DISCARD_COMBINED_REGRESSION',
      'DISCARD_COMBINED_REGRESSION',
    ]);
  });

  it('a failing baseline drops only the minor step and withdraws what passed on the whole set', () => {
    const out = applyDynamicRules(set, [
      { checks: checks(['Passed', 'OK'], ['Failed', 'BASELINE_ALREADY_FAILING']) },
    ]);
    expect(verdicts(out.remediations)).toEqual(['verified', 'DISCARD_VERIFICATION_FAILED']);
    expect(out.combinedVerification.map((v) => `${v.checkId} ${v.reasonCode}`)).toEqual([
      'V8 VERIFIED_ON_DIFFERENT_SET',
      'V9 NO_TSCONFIG',
      'V10 BASELINE_ALREADY_FAILING',
    ]);
  });

  it('missing results keep patch steps and drop minor ones', () => {
    const out = applyDynamicRules(set);
    expect(verdicts(out.remediations)).toEqual(['verified', 'DISCARD_VERIFICATION_NOT_RUN']);
    expect(out.combinedVerification.every((v) => v.status === 'Not Run')).toBe(true);
  });

  it('never keeps a fix that was built on top of a dropped one', () => {
    const out = applyDynamicRules([remediation('b', 'minor'), remediation('a', 'patch')]);
    expect(verdicts(out.remediations)).toEqual([
      'DISCARD_VERIFICATION_NOT_RUN',
      'DISCARD_VERIFICATION_NOT_RUN',
    ]);
  });
});

describe('a command that runs out of time with the fixes', () => {
  const MINUTE = 60_000;

  /** Runs the whole job on a fake clock. Each command needs the given time and then succeeds. */
  const run = async (needs: (pass: Pass, command: string) => number) => {
    const root = mkdtempSync(join(tmpdir(), 're-dyn-'));
    const checkout = (dir: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package-lock.json'), '{}');
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ scripts: { build: 'build', test: 'vitest' } }),
      );
      return {
        dir,
        applyPatch: async () => null,
        addWorktree: async (path: string) => checkout(path),
      } as unknown as Workspace;
    };
    let clock = 0;
    const [project] = await verifyDynamic({
      head: checkout(join(root, 'head')),
      headSha: 'a'.repeat(40),
      scratchDir: root,
      config: DEFAULT_CONFIG,
      remediations: [remediation('a', 'patch')],
      log: () => undefined,
      now: () => clock,
      runner: {
        run: async (cmd: ToolCommand) => {
          const pass = basename(cmd.cwd ?? '') as Pass;
          const wanted = needs(pass, [cmd.command, ...cmd.args].join(' '));
          const durationMs = Math.min(wanted, cmd.timeoutMs);
          clock += durationMs;
          const timedOut = wanted > cmd.timeoutMs;
          return {
            exitCode: timedOut ? null : 0,
            stdout: '',
            stderr: '',
            timedOut,
            truncated: false,
            durationMs,
          };
        },
      },
    });
    return (project?.checks ?? []).map((c) => `${c.checkId} ${c.status} ${c.reasonCode}`);
  };

  type Needs = Record<'npm ci' | 'build' | 'npm test', number>;
  const minutes = (patched: Needs, baseline: Needs) => (pass: Pass, command: string) => {
    const needs = pass === 'baseline' ? baseline : patched;
    const step = command.startsWith('npm ci')
      ? 'npm ci'
      : command.endsWith('npm test')
        ? 'npm test'
        : 'build';
    return needs[step] * MINUTE;
  };

  it('is not a regression when the original code needed about as long', async () => {
    // The second install is faster because the npm cache is warm, so the same suite now fits.
    const out = await run(
      minutes(
        { 'npm ci': 1, build: 0.1, 'npm test': 7 },
        { 'npm ci': 0.2, build: 0.1, 'npm test': 7 },
      ),
    );
    expect(out).toEqual(['V8 Passed OK', 'V9 Not Applicable NO_TSCONFIG', 'V10 Not Run TIMEOUT']);
  });

  it('is not a regression when no time was left to start it', async () => {
    const out = await run(
      minutes(
        { 'npm ci': 0.5, build: 7, 'npm test': 1 },
        { 'npm ci': 0.5, build: 5, 'npm test': 1 },
      ),
    );
    expect(out).toEqual(['V8 Passed OK', 'V9 Not Applicable NO_TSCONFIG', 'V10 Not Run TIMEOUT']);
  });

  it('is a regression when the original code is clearly faster', async () => {
    const hangs = await run(
      minutes(
        { 'npm ci': 1, build: 0.1, 'npm test': 60 },
        { 'npm ci': 1, build: 0.1, 'npm test': 1 },
      ),
    );
    expect(hangs).toContain('V10 Failed REGRESSION');
    const buildHangs = await run(
      minutes(
        { 'npm ci': 1, build: 60, 'npm test': 1 },
        { 'npm ci': 1, build: 0.1, 'npm test': 1 },
      ),
    );
    expect(buildHangs).toContain('V8 Failed REGRESSION');
  });
});

describe('the typecheck of the project (ADR-047)', () => {
  /**
   * Runs the job over real directories and returns the checks and the typecheck commands.
   * `during` runs in place of `npm ci`, the first command that can execute the project's code.
   */
  const run = async (
    scripts: unknown,
    over: {
      tsc?: boolean;
      tsconfig?: string;
      fails?: (pass: Pass) => boolean;
      testFails?: boolean;
      during?: (dir: string) => void;
    } = {},
  ) => {
    const root = mkdtempSync(join(tmpdir(), 're-type-'));
    const checkout = (dir: string) => {
      mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true });
      writeFileSync(join(dir, 'package-lock.json'), '{}');
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts }));
      if (over.tsc) {
        writeFileSync(join(dir, 'tsconfig.json'), over.tsconfig ?? '{}');
        writeFileSync(join(dir, 'node_modules', '.bin', 'tsc'), '');
      }
      return {
        dir,
        applyPatch: async () => null,
        addWorktree: async (path: string) => checkout(path),
      } as unknown as Workspace;
    };
    const commands: string[] = [];
    const [project] = await verifyDynamic({
      head: checkout(join(root, 'head')),
      headSha: 'a'.repeat(40),
      scratchDir: root,
      config: DEFAULT_CONFIG,
      remediations: [remediation('a', 'patch')],
      log: () => undefined,
      runner: {
        run: async (cmd: ToolCommand) => {
          const pass = basename(cmd.cwd ?? '') as Pass;
          const line = [cmd.command.split('/').pop(), ...cmd.args].join(' ');
          const typecheck = /typecheck|tsc/.test(line);
          if (typecheck) commands.push(`${pass}: ${line}`);
          else over.during?.(cmd.cwd as string);
          return {
            exitCode:
              (typecheck && over.fails?.(pass)) || (over.testFails && line.endsWith('npm test'))
                ? 1
                : 0,
            stdout: '',
            stderr: '',
            timedOut: false,
            truncated: false,
            durationMs: 1,
          };
        },
      },
    });
    const v9 = project?.checks.find((c) => c.checkId === 'V9');
    return { v9: `${v9?.status} ${v9?.reasonCode}`, commands };
  };
  const SCRIPT = { typecheck: 'tsc -p config' };

  it.each([true, false])('uses its own script (with a root tsconfig.json: %s)', async (tsc) => {
    expect(await run(SCRIPT, { tsc })).toEqual({
      v9: 'Passed OK',
      commands: ['patched: sh -c npm run typecheck'],
    });
  });

  it.each([undefined, {}, { typecheck: ' ' }, { typecheck: true }, { typeCheck: 'tsc' }])(
    'falls back to tsc with the scripts %j',
    async (scripts) => {
      expect(await run(scripts, { tsc: true })).toEqual({
        v9: 'Passed OK',
        commands: ['patched: tsc --noEmit'],
      });
      expect(await run(scripts)).toEqual({ v9: 'Not Applicable NO_TSCONFIG', commands: [] });
    },
  );

  it.each([
    '{ "files": [] }',
    '{ "files": [], "include": [] }',
    // A solution: `tsc --noEmit` passes without looking at the projects it refers to.
    '{ // comment\n "files": [], "references": [{ "path": "app" }], }',
  ])('has nothing to check with the root configuration %s', async (tsconfig) => {
    expect(await run({}, { tsc: true, tsconfig })).toEqual({
      v9: 'Not Applicable NO_TSCONFIG',
      commands: [],
    });
    expect((await run(SCRIPT, { tsc: true, tsconfig })).v9).toBe('Passed OK');
  });

  it.each([
    '{ "files": ["a.ts"] }',
    '{ "include": [] }',
    '{ "files": [], "include": ["src"] }',
    '{ "files": [], "extends": "./base.json" }',
    '{ "files": [], ',
    'null',
    '',
  ])('still runs tsc with the root configuration %j', async (tsconfig) => {
    const out = await run({}, { tsc: true, tsconfig });
    expect(out.commands).toEqual(['patched: tsc --noEmit']);
  });

  it('follows Rule R like any other command', async () => {
    const both = ['patched: sh -c npm run typecheck', 'baseline: sh -c npm run typecheck'];
    expect(await run(SCRIPT, { fails: (pass) => pass !== 'baseline' })).toEqual({
      v9: 'Failed REGRESSION',
      commands: [...both, 'retry: sh -c npm run typecheck'],
    });
    expect(await run(SCRIPT, { fails: () => true })).toEqual({
      v9: 'Failed BASELINE_ALREADY_FAILING',
      commands: both,
    });
  });

  it('is not repeated on the original code when it passes with the fixes', async () => {
    const out = await run({ ...SCRIPT, test: 'vitest' }, { testFails: true });
    expect(out).toEqual({ v9: 'Passed OK', commands: ['patched: sh -c npm run typecheck'] });
  });

  it('is decided before any code of the pull request runs', async () => {
    const rewrite = (scripts: unknown) => (dir: string) =>
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts }));
    const removed = await run(SCRIPT, { tsc: true, during: rewrite({}) });
    expect(removed.commands).toEqual(['patched: sh -c npm run typecheck']);
    const added = await run({}, { tsc: true, during: rewrite(SCRIPT) });
    expect(added.commands).toEqual(['patched: tsc --noEmit']);
    const emptied = await run(
      {},
      {
        tsc: true,
        during: (dir) => writeFileSync(join(dir, 'tsconfig.json'), '{ "files": [] }'),
      },
    );
    expect(emptied.commands).toEqual(['patched: tsc --noEmit']);
  });
});

describe('a failure that does not repeat (ADR-048)', () => {
  type Step = 'npm ci' | 'build' | 'tsc' | 'npm test';
  /** Runs the job; `fails` says which steps fail in each checkout. */
  const run = async (
    fails: Partial<Record<Pass, Step[]>>,
    over: {
      scripts?: Record<string, string>;
      hangs?: boolean;
      minutes?: number;
      fixes?: Remediation[];
    } = {},
  ) => {
    const root = mkdtempSync(join(tmpdir(), 're-retry-'));
    const applied: string[] = [];
    const checkout = (dir: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package-lock.json'), '{}');
      const scripts = over.scripts ?? { build: 'b', typecheck: 't', test: 'vitest' };
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts }));
      return {
        dir,
        applyPatch: async () => (applied.push(basename(dir)), null),
        addWorktree: async (path: string) => checkout(path),
      } as unknown as Workspace;
    };
    const commands: string[] = [];
    let clock = 0;
    const [project] = await verifyDynamic({
      head: checkout(join(root, 'head')),
      headSha: 'a'.repeat(40),
      scratchDir: root,
      config: DEFAULT_CONFIG,
      remediations: over.fixes ?? [remediation('a', 'patch')],
      log: () => undefined,
      now: () => clock,
      runner: {
        run: async (cmd: ToolCommand) => {
          const alone = cmd.cwd?.includes('without-parents') ? ' alone' : '';
          const pass = `${basename(cmd.cwd ?? '')}${alone}` as Pass;
          const line = [cmd.command, ...cmd.args].join(' ');
          const step: Step = line.startsWith('npm ci')
            ? 'npm ci'
            : line.endsWith('typecheck')
              ? 'tsc'
              : line.endsWith('npm test')
                ? 'npm test'
                : 'build';
          commands.push(`${pass}: ${step}`);
          const bad = fails[pass]?.includes(step) === true;
          const timedOut = bad && over.hangs === true;
          const slow = over.minutes !== undefined && step === 'npm test';
          const durationMs = timedOut
            ? cmd.timeoutMs
            : slow
              ? (over.minutes ?? 0) * 60_000
              : pass === 'retry'
                ? 5
                : 1;
          clock += durationMs;
          const exitCode = timedOut ? null : bad ? 1 : 0;
          return { exitCode, stdout: '', stderr: '', timedOut, truncated: false, durationMs };
        },
      },
    });
    const results = project?.checks ?? [];
    return {
      checks: results.map((c) => `${c.checkId} ${c.status} ${c.reasonCode}`),
      ms: results.map((c) => c.durationMs),
      retry: commands.filter((c) => c.startsWith('retry')).map((c) => c.slice(7)),
      applied,
      results,
      project: project as ProjectChecks,
      withoutParentUpdates: project?.withoutParentUpdates,
      passes: [...new Set(commands.map((c) => c.split(':')[0]))],
    };
  };

  it('does not blame the fixes, and says that it had to repeat', async () => {
    const build = await run({ patched: ['build'] });
    expect(build.checks).toEqual(['V8 Passed PASSED_ON_RETRY', 'V9 Passed OK', 'V10 Passed OK']);
    expect(build.retry).toEqual(['npm ci', 'build']);
    expect(build.ms).toEqual([10, 1, 1]);
    // The repeated code has the fixes too, in a checkout of its own.
    expect(build.applied).toEqual(['patched', 'retry']);
    expect(schemaErrors('dynamic-results', dynamicResults(build.results))).toEqual([]);

    const types = await run({ patched: ['tsc'] });
    expect(types.checks).toEqual(['V8 Passed OK', 'V9 Passed PASSED_ON_RETRY', 'V10 Passed OK']);
    expect(types.retry).toEqual(['npm ci', 'build', 'tsc']);
    const test = await run({ patched: ['npm test'] });
    expect(test.checks).toEqual(['V8 Passed OK', 'V9 Passed OK', 'V10 Passed PASSED_ON_RETRY']);
    expect(test.retry).toEqual(['npm ci', 'build', 'npm test']);
    expect(test.ms).toEqual([2, 1, 5]);

    const kept = applyDynamicRules(set, [build.project]);
    expect(verdicts(kept.remediations)).toEqual(['verified', 'verified']);
    expect(kept.combinedVerification[0]?.evidence.summary).toBe(
      'Install and build failed once on the patched code and passed when repeated.',
    );
  });

  it('is still a regression when it repeats', async () => {
    const out = await run({ patched: ['build', 'npm test'], retry: ['build'] });
    expect(out.checks).toEqual([
      'V8 Failed REGRESSION',
      'V9 Passed OK',
      'V10 Passed PASSED_ON_RETRY',
    ]);
    const install = await run({ patched: ['build'], retry: ['npm ci'] });
    expect(install.checks[0]).toBe('V8 Failed REGRESSION');
  });

  it('is still a regression when no time is left to repeat it', async () => {
    const half = DEFAULT_CONFIG.verification.timeoutMinutes / 2;
    const out = await run({ patched: ['npm test'] }, { minutes: half });
    expect(out.checks[2]).toBe('V10 Failed REGRESSION');
    expect(out.retry).toEqual([]);
  });

  it('checks what the failed install had left out', async () => {
    const out = await run({ patched: ['npm ci'] });
    expect(out.checks).toEqual(['V8 Passed PASSED_ON_RETRY', 'V9 Passed OK', 'V10 Passed OK']);
    const bare = await run({ patched: ['npm ci'] }, { scripts: {} });
    expect(bare.checks).toEqual([
      'V8 Passed PASSED_ON_RETRY',
      'V9 Not Applicable NO_TSCONFIG',
      'V10 Not Run NO_TEST_SCRIPT',
    ]);
    // Nothing to compare this failure with: it is neither a pass nor a regression.
    const test = await run({ patched: ['npm ci'], retry: ['npm test'] });
    expect(test.checks).toEqual([
      'V8 Passed PASSED_ON_RETRY',
      'V9 Passed OK',
      'V10 Not Run INSTALL_FAILED',
    ]);
    const twice = await run({ patched: ['npm ci'], retry: ['npm ci'] });
    expect(twice.checks).toEqual([
      'V8 Failed REGRESSION',
      'V9 Not Run INSTALL_FAILED',
      'V10 Not Run INSTALL_FAILED',
    ]);
  });

  it('repeats nothing that the original code also fails, or that ran out of time', async () => {
    const both = await run({ patched: ['npm test'], baseline: ['npm test'] });
    expect(both.checks[2]).toBe('V10 Failed BASELINE_ALREADY_FAILING');
    expect(both.retry).toEqual([]);
    const hung = await run({ patched: ['npm test'] }, { hangs: true });
    expect(hung.checks[2]).toBe('V10 Failed REGRESSION');
    expect(hung.retry).toEqual([]);
    const mixed = await run({ patched: ['build', 'npm test'], baseline: ['npm test'] });
    expect(mixed.checks).toEqual([
      'V8 Passed PASSED_ON_RETRY',
      'V9 Passed OK',
      'V10 Failed BASELINE_ALREADY_FAILING',
    ]);
    expect(mixed.retry).toEqual(['npm ci', 'build']);
  });

  describe('of an update made for another package (ADR-049)', () => {
    const base = remediation('parent', 'patch');
    const parent = { ...base, plan: { ...base.plan, updatedFor: 'bad@1.0.0' } } as Remediation;
    const fixes = [remediation('a', 'patch'), parent];
    const twice: Step[] = ['npm test'];
    const broken = { patched: twice, retry: twice };

    it('does not take the other fixes with it', async () => {
      const out = await run(broken, { fixes });
      expect(out.checks).toEqual(['V8 Passed OK', 'V9 Passed OK', 'V10 Passed OK']);
      expect(out.withoutParentUpdates).toBe(true);
      expect(out.passes).toEqual(['patched', 'baseline', 'retry', 'patched alone']);
      expect(out.applied).toEqual(['patched', 'patched', 'retry', 'retry', 'patched']);
      const judged = applyDynamicRules(fixes, [out.project]);
      expect(verdicts(judged.remediations)).toEqual(['verified', 'DISCARD_COMBINED_REGRESSION']);
      expect(judged.combinedVerification.map((v) => v.status)).toEqual(Array(3).fill('Passed'));
      const written = { ...dynamicResults([]), projects: [out.project] };
      expect(schemaErrors('dynamic-results', written)).toEqual([]);
    });

    it('discards them all when they fail without it too', async () => {
      const out = await run(
        { ...broken, 'patched alone': ['build'], 'retry alone': ['build'] },
        { fixes },
      );
      expect(out.checks).toEqual(['V8 Passed OK', 'V9 Passed OK', 'V10 Failed REGRESSION']);
      expect(out.withoutParentUpdates).toBeUndefined();
    });

    it('discards them all when no time is left to know', async () => {
      const minutes = DEFAULT_CONFIG.verification.timeoutMinutes / 3 + 0.01;
      const out = await run(broken, { fixes, minutes });
      expect(out.checks[2]).toBe('V10 Failed REGRESSION');
      expect(out.withoutParentUpdates).toBeUndefined();
    });

    it('is not checked apart when all is well, or when there is nothing else', async () => {
      const well = await run({}, { fixes });
      expect(well.passes).toEqual(['patched']);
      expect(well.withoutParentUpdates).toBeUndefined();
      for (const only of [[parent], [remediation('a', 'patch')]]) {
        const out = await run(broken, { fixes: only });
        expect(out.passes).toEqual(['patched', 'baseline', 'retry']);
        expect(out.checks[2]).toBe('V10 Failed REGRESSION');
      }
    });
  });
});

describe('untrusted output', () => {
  it('cannot issue workflow commands', () => {
    for (const line of quoteUntrusted('::add-mask::x\r  ::error::y\n##[group]z')) {
      expect(line.startsWith('| ')).toBe(true);
      expect(line).not.toContain('##[');
    }
  });

  it('a command that leaves a child holding the pipes is still cut off', async () => {
    const res = await new ProcessToolRunner().run({
      command: 'sh',
      args: ['-c', 'echo start; sleep 60 & sleep 60'],
      timeoutMs: 500,
      killTree: true,
    });
    expect(res.timedOut).toBe(true);
    expect(res.durationMs).toBeLessThan(20_000);
  }, 30_000);

  it('keeps the end of long output when asked', async () => {
    const res = await new ProcessToolRunner().run({
      command: 'sh',
      args: ['-c', 'i=0; while [ $i -lt 200 ]; do echo line-$i; i=$((i+1)); done'],
      timeoutMs: 10_000,
      keepTail: true,
      maxOutputBytes: 64,
    });
    expect(res.truncated).toBe(true);
    expect(res.stdout.trimEnd().endsWith('line-199')).toBe(true);
    expect(Buffer.byteLength(res.stdout)).toBeLessThanOrEqual(64);
  });
});

describe('Node.js of the project (plan B6)', () => {
  it('reads the version of the node on the PATH', async () => {
    const version = await projectNodeVersion(new ProcessToolRunner(), tmpdir());
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('ignores anything that is not a plain version', async () => {
    const answering = (stdout: string, exitCode = 0) => ({
      run: async () => ({
        exitCode,
        stdout,
        stderr: '',
        timedOut: false,
        truncated: false,
        durationMs: 1,
      }),
    });
    expect(await projectNodeVersion(answering('v22.11.0\n'), '/')).toBe('22.11.0');
    expect(await projectNodeVersion(answering('v22.11.0 ::warning::x'), '/')).toBeUndefined();
    expect(await projectNodeVersion(answering('', 127), '/')).toBeUndefined();
  });
});

describe('publish rejects artifacts replaced after the trusted job wrote them', () => {
  it('fails closed when the analysis does not match the digest of the job output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 're-pin-'));
    await writeArtifact(dir, ARTIFACT_FILES.analysis, 'analysis', analysis());
    const summary = join(dir, 'summary.md');
    writeFileSync(summary, '');
    const lines: string[] = [];
    for (const digest of ['0'.repeat(64), '']) {
      const code = await main(
        {
          INPUT_MODE: 'publish',
          'INPUT_ARTIFACT-DIR': dir,
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_STEP_SUMMARY: summary,
          RE_ANALYSIS_SHA256: digest,
        },
        { log: createLogger((l) => lines.push(l)) },
      );
      expect(code).toBe(1);
    }
    expect(lines.join('\n')).toContain('ARTIFACT_SCHEMA_INVALID');
  });
});
