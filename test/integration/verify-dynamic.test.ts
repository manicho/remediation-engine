import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DynamicResultsArtifact } from '../../src/audit/index.ts';
import type { RunRecord } from '../../src/domain/index.ts';
import { ProcessToolRunner } from '../../src/execution/index.ts';
import { main } from '../../src/main.ts';
import { createLogger, schemaErrors, sha256Hex } from '../../src/shared/index.ts';
import type { BuiltRepo } from '../helpers/repo-builder.ts';
import { buildRepo, npmProject } from '../helpers/repo-builder.ts';
import type { DependencyPlan } from '../../src/domain/index.ts';

const TOOLS_DIR =
  process.env['RE_TOOLS_DIR'] ?? join(homedir(), '.cache', 'remediation-engine', 'tools');

const PATCHABLE = { 'ansi-regex': '5.0.0', json5: '^2.2.1' };
const BEFORE = '2022-11-01';
const node = (code: string): string => `node -e "${code}"`;

/** The variables a runner gives the engine; none may reach the pull request's code. */
const SENSITIVE = { GITHUB_TOKEN: 'ghs_not_a_real_one', ACTIONS_RUNTIME_TOKEN: 'not-a-real-one' };

async function pipeline(repo: BuiltRepo) {
  const lines: string[] = [];
  const run = (mode: string) =>
    main(
      repo.env({
        INPUT_MODE: mode,
        RE_TOOLS_DIR: TOOLS_DIR,
        'INPUT_DYNAMIC-DIR': repo.artifactDir,
      }),
      {
        log: createLogger((l) => lines.push(l)),
        runner: new ProcessToolRunner({ ...process.env, ...SENSITIVE }),
      },
    );
  for (const mode of ['analyze', 'verify-static', 'verify-dynamic', 'publish']) {
    expect(await run(mode), `${mode}\n${lines.join('\n')}`).toBe(0);
  }
  const read = <T>(file: string): T =>
    JSON.parse(readFileSync(join(repo.artifactDir, file), 'utf8')) as T;
  const dynamic = read<DynamicResultsArtifact>('dynamic-results.json');
  const projects = dynamic.projects.map((p) =>
    p.checks.map((c) => `${c.checkId} ${c.status} ${c.reasonCode}`),
  );
  const record = read<RunRecord>('remediation-run.json');
  expect(schemaErrors('dynamic-results', dynamic)).toEqual([]);
  expect(schemaErrors('remediation-run', record)).toEqual([]);
  return {
    repo,
    record,
    lines,
    projects,
    checks: projects[0] ?? [],
    statuses: Object.fromEntries(
      record.remediations.map((r) => [
        (r.plan as DependencyPlan).packageName,
        r.discardCode ?? r.status,
      ]),
    ),
  };
}

describe('verify-dynamic with real npm', () => {
  it('publishes the other fixes when an update made for another package breaks the tests', async () => {
    // Only the update of concurrently, made because of shell-quote, fails these tests (ADR-049).
    const test = node(
      "process.exit(require('./node_modules/concurrently/package.json').version==='9.2.4'?0:1)",
    );
    const repo = buildRepo('dep-vulnerable', {
      headFiles: npmProject({ concurrently: '9.2.4', json5: '2.2.1' }, '2026-11-10', {
        scripts: { test },
      }),
    });
    const out = await pipeline(repo);
    expect(out.checks[2]).toBe('V10 Passed OK');
    expect(out.statuses).toEqual({
      json5: 'verified',
      concurrently: 'DISCARD_COMBINED_REGRESSION',
    });
  });

  it('builds, typechecks and tests the patched code without any sensitive variable', async () => {
    const repo = buildRepo('dep-vulnerable', {
      headFiles: {
        ...npmProject(PATCHABLE, BEFORE, {
          scripts: {
            build: node(''),
            test: node(
              'process.exit(Object.keys(process.env).some((k)=>/TOKEN|SECRET|ACTIONS_/.test(k))?1:0)',
            ),
          },
          devDependencies: { typescript: '4.8.4' },
        }),
        'tsconfig.json': '{ "compilerOptions": { "strict": true }, "files": ["types.ts"] }\n',
        'types.ts': 'export const answer: number = 42;\n',
      },
    });
    const out = await pipeline(repo);
    expect(out.checks).toEqual(['V8 Passed OK', 'V9 Passed OK', 'V10 Passed OK']);
    expect(out.statuses).toEqual({ 'ansi-regex': 'verified', json5: 'verified' });
    // The digests the later jobs check are published as outputs.
    const outputs = readFileSync(join(repo.artifactDir, '..', 'output.txt'), 'utf8');
    for (const [name, file] of [
      ['analysis-sha256', 'analysis.json'],
      ['candidates-sha256', 'candidates.json'],
    ] as const) {
      expect(outputs).toContain(name);
      expect(outputs).toContain(sha256Hex(readFileSync(join(repo.artifactDir, file))));
    }
  });

  it("uses the project's typecheck script instead of a root tsconfig that fails (ADR-047)", async () => {
    // `tsc --noEmit` on this root configuration always fails: its list of files is empty.
    const project = (typecheck?: string) =>
      buildRepo('dep-vulnerable', {
        headFiles: {
          ...npmProject(PATCHABLE, BEFORE, {
            ...(typecheck ? { scripts: { typecheck } } : {}),
            devDependencies: { typescript: '4.8.4' },
          }),
          'tsconfig.json': '{ "files": [] }\n',
          'config/tsconfig.json': '{ "files": ["../types.ts"] }\n',
          'types.ts': 'export const answer: number = 42;\n',
        },
      });
    const own = await pipeline(project('tsc --noEmit -p config'));
    expect(own.checks[1]).toBe('V9 Passed OK');
    expect(own.statuses).toEqual({ 'ansi-regex': 'verified', json5: 'verified' });
    const plain = await pipeline(project());
    expect(plain.checks[1]).toBe('V9 Not Applicable NO_TSCONFIG');
    expect(plain.statuses).toEqual({ 'ansi-regex': 'verified', json5: 'verified' });
  });

  it('S9: a regression discards every fix', async () => {
    const test = node("process.exit(require('ansi-regex/package.json').version==='5.0.0'?0:1)");
    const out = await pipeline(
      buildRepo('dep-vulnerable', {
        headFiles: npmProject(PATCHABLE, BEFORE, { scripts: { test } }),
      }),
    );
    expect(out.checks).toEqual([
      'V8 Passed NO_BUILD_SCRIPT',
      'V9 Not Applicable NO_TSCONFIG',
      'V10 Failed REGRESSION',
    ]);
    expect(out.statuses).toEqual({
      'ansi-regex': 'DISCARD_COMBINED_REGRESSION',
      json5: 'DISCARD_COMBINED_REGRESSION',
    });
  });

  it('a failure that does not repeat discards nothing (ADR-048)', async () => {
    const marker = `re-flaky-${randomUUID()}`;
    // Fails the first time it runs with the fix, and never with the original code.
    const test = node(
      `const fs=require('fs'),f=require('path').join(require('os').tmpdir(),'${marker}');if(require('ansi-regex/package.json').version!=='5.0.0'&&!fs.existsSync(f)){fs.writeFileSync(f,'');process.exit(1)}`,
    );
    const out = await pipeline(
      buildRepo('dep-vulnerable', {
        headFiles: npmProject(PATCHABLE, BEFORE, { scripts: { test } }),
      }),
    );
    expect(out.checks).toEqual([
      'V8 Passed NO_BUILD_SCRIPT',
      'V9 Not Applicable NO_TSCONFIG',
      'V10 Passed PASSED_ON_RETRY',
    ]);
    expect(out.statuses).toEqual({ 'ansi-regex': 'verified', json5: 'verified' });
  });

  it('a minor step is kept only with passing tests; a failing baseline keeps the patch steps', async () => {
    const deps = { 'ansi-regex': '5.0.0', 'tough-cookie': '4.0.0' };
    const passing = await pipeline(
      buildRepo('dep-vulnerable', {
        headFiles: npmProject(deps, BEFORE, { scripts: { test: node('') } }),
      }),
    );
    expect(passing.statuses).toEqual({ 'ansi-regex': 'verified', 'tough-cookie': 'verified' });
    // Patch steps come first in the chain, so dropping the minor ones leaves a valid prefix.
    expect(passing.record.remediations.map((r) => (r.plan as DependencyPlan).jump)).toEqual([
      'patch',
      'minor',
    ]);

    const failing = await pipeline(
      buildRepo('dep-vulnerable', {
        headFiles: npmProject(deps, BEFORE, { scripts: { test: 'exit 1' } }),
      }),
    );
    expect(failing.checks[2]).toBe('V10 Failed BASELINE_ALREADY_FAILING');
    expect(failing.statuses).toEqual({
      'ansi-regex': 'verified',
      'tough-cookie': 'DISCARD_VERIFICATION_FAILED',
    });
  });

  it('checks each project with its own fixes and scripts (ADR-050)', async () => {
    const inside = (dir: string, files: Record<string, string>) =>
      Object.fromEntries(Object.entries(files).map(([path, text]) => [`${dir}/${path}`, text]));
    const regression = node(
      "process.exit(require('ansi-regex/package.json').version==='5.0.0'?0:1)",
    );
    const repo = buildRepo('dep-vulnerable', {
      headFiles: {
        ...npmProject({ json5: '2.2.1' }, BEFORE, { scripts: { test: node('') } }),
        // One of its fixes breaks its tests.
        ...inside('api', npmProject(PATCHABLE, BEFORE, { scripts: { test: regression } })),
        // A minor step with tests that pass, which only find their package in this directory.
        ...inside(
          'packages/web',
          npmProject({ 'tough-cookie': '4.0.0' }, BEFORE, {
            scripts: { build: node(''), test: node("require('tough-cookie')") },
          }),
        ),
        'packages/web/.nvmrc': '22\n',
      },
    });
    const out = await pipeline(repo);
    expect(out.projects.map((checks) => checks[2])).toEqual([
      'V10 Passed OK',
      'V10 Failed REGRESSION',
      'V10 Passed OK',
    ]);
    expect(
      out.record.remediations.map((r) => {
        const { projectDir, packageName, jump } = r.plan as DependencyPlan;
        return `${projectDir} ${packageName} ${jump} ${r.discardCode ?? r.status}`;
      }),
    ).toEqual([
      'api ansi-regex patch DISCARD_COMBINED_REGRESSION',
      'api json5 patch DISCARD_COMBINED_REGRESSION',
      ' json5 patch verified',
      'packages/web tough-cookie minor verified',
    ]);
    const outputs = readFileSync(join(repo.artifactDir, '..', 'output.txt'), 'utf8');
    expect(outputs).toMatch(/node-version-file<<(\S+)\npackages\/web\/\.nvmrc\n\1/);
  });

  it('a project without tests keeps patch fixes and declares the checks Not Run', async () => {
    const out = await pipeline(
      buildRepo('dep-vulnerable', {
        headFiles: npmProject({ ...PATCHABLE, 'tough-cookie': '4.0.0' }, BEFORE),
      }),
    );
    expect(out.checks[2]).toBe('V10 Not Run NO_TEST_SCRIPT');
    expect(out.statuses).toEqual({ 'ansi-regex': 'verified', json5: 'verified' });
    const tough = out.record.decisions.find((d) => {
      const f = out.record.findings.new.find((x) => x.id === d.findingId);
      return (f?.location as { packageName?: string }).packageName === 'tough-cookie';
    });
    expect(tough).toMatchObject({ action: 'abstain', code: 'ABSTAIN_MINOR_REQUIRES_TESTS' });
  });
});
