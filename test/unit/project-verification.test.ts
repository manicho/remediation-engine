import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_FILES,
  buildManifest,
  buildRunRecord,
  writeArtifact,
} from '../../src/audit/index.ts';
import type { CandidatesArtifact } from '../../src/audit/index.ts';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import { enclosingProject, projectsOf } from '../../src/domain/index.ts';
import type {
  DependencyPlan,
  DynamicCheck,
  EffectiveConfig,
  ProjectChecks,
  Remediation,
  RunRecord,
  SqliPlan,
} from '../../src/domain/index.ts';
import type { ToolCommand, Workspace } from '../../src/execution/index.ts';
import { main } from '../../src/main.ts';
import { nodeVersionFile } from '../../src/pipeline/node-version.ts';
import { renderComment, renderPullRequestBody } from '../../src/reporting/index.ts';
import { createLogger, schemaErrors, sha256Hex } from '../../src/shared/index.ts';
import {
  applyDynamicRules,
  pendingDynamicChecks,
  projectLabel,
  verifyDynamic,
} from '../../src/verification/index.ts';
import { planOf } from '../helpers/npm-world.ts';
import { SHA_A, analysis } from '../helpers/records.ts';

/** Every project that has fixes is built and tested, each one with its own (ADR-050). */

const MINUTE = 60_000;
const ROOT = 'the repository root';

const fix = (name: string, projectDir = '', over: Partial<DependencyPlan> = {}): Remediation => ({
  id: name,
  findingIds: [name],
  remediatorId: 'npm-dependency',
  plan: planOf(name, {
    projectDir,
    lockfilePath: projectDir === '' ? 'package-lock.json' : `${projectDir}/package-lock.json`,
    ...over,
  }),
  patch: { unifiedDiff: name, sha256: sha256Hex(name), changedFiles: [], changedLines: 0 },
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
const MINOR = { to: '1.1.0', jump: 'minor' } as const;

const outcome = (
  v8: `${DynamicCheck['status']} ${DynamicCheck['reasonCode']}`,
  v10: `${DynamicCheck['status']} ${DynamicCheck['reasonCode']}`,
): ProjectChecks => ({
  checks: (
    [
      ['V8', v8],
      ['V9', 'Not Applicable NO_TSCONFIG'],
      ['V10', v10],
    ] as const
  ).map(([checkId, text]) => {
    const [, status, reasonCode] = /^(.+) (\w+)$/.exec(text) ?? [];
    return { checkId, status, reasonCode, durationMs: 1000 } as DynamicCheck;
  }),
});
const PASSED = outcome('Passed OK', 'Passed OK');
const REGRESSION = outcome('Passed OK', 'Failed REGRESSION');
const BASELINE = outcome('Passed OK', 'Failed BASELINE_ALREADY_FAILING');
const UNTESTED = outcome('Passed OK', 'Not Run NO_TEST_SCRIPT');
const verdicts = (rs: readonly Remediation[]) =>
  Object.fromEntries(rs.map((r) => [r.id, r.discardCode ?? r.status]));

describe('the project a change belongs to', () => {
  it('is the closest one above the file with a lockfile of its own', () => {
    const locks = ['package-lock.json', 'app/package-lock.json', 'app/web/package-lock.json'];
    const of = (file: string) => enclosingProject(file, locks);
    expect(of('index.js')).toBe('');
    expect(of('lib/a.js')).toBe('');
    expect(of('app/src/deep/a.js')).toBe('app');
    expect(of('app/web/a.js')).toBe('app/web');
    expect(of('app/website/a.js')).toBe('app');
    expect(of('application/a.js')).toBe('');
    expect(enclosingProject('app/a.js', [])).toBe('');
  });

  it('lists each project once, the root first', () => {
    expect(projectsOf([fix('a', 'web'), fix('b', 'api'), fix('c'), fix('d', 'api')])).toEqual([
      '',
      'api',
      'web',
    ]);
    const sqli = { plan: { kind: 'sqli', filePath: 'api/src/a.js' } as SqliPlan };
    expect(projectsOf([sqli])).toEqual(['']);
    expect(projectsOf([{ plan: { ...sqli.plan, projectDir: 'api' } }])).toEqual(['api']);
  });
});

describe('verify-dynamic with several projects', () => {
  type Files = Record<string, string>;
  const project = (scripts: Record<string, string>): string => JSON.stringify({ scripts });
  const ALL = { build: 'b', typecheck: 't', test: 'vitest' };

  /** Runs the job on a fake clock over real directories. `needs` gives the minutes of a command. */
  const run = async (
    fixes: Remediation[],
    over: {
      scripts?: Record<string, Record<string, string>>;
      files?: Files;
      withoutLock?: string[];
      verification?: Partial<EffectiveConfig['verification']>;
      fails?: (command: string, applied: string[]) => boolean;
      needs?: (command: string) => number;
      during?: (dir: string) => void;
    } = {},
  ) => {
    const root = mkdtempSync(join(tmpdir(), 're-proj-'));
    const dirs = projectsOf(fixes);
    const applied = new Map<string, string[]>();
    const checkout = (dir: string) => {
      const files: Files = { ...over.files };
      for (const p of dirs) {
        const at = p === '' ? '' : `${p}/`;
        files[`${at}package.json`] ??= project(over.scripts?.[p] ?? ALL);
        if (!over.withoutLock?.includes(p)) files[`${at}package-lock.json`] = '{}';
      }
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
      }
      const patches: string[] = [];
      applied.set(dir, patches);
      return {
        dir,
        applyPatch: async (diff: string) => (patches.push(diff), null),
        addWorktree: async (path: string) => checkout(path),
      } as unknown as Workspace;
    };
    const commands: string[] = [];
    const limits: number[] = [];
    const log: string[] = [];
    let clock = 0;
    const results = await verifyDynamic({
      head: checkout(join(root, 'head')),
      headSha: SHA_A,
      scratchDir: join(root, 'scratch'),
      config: {
        ...DEFAULT_CONFIG,
        verification: { ...DEFAULT_CONFIG.verification, ...over.verification },
      },
      remediations: fixes,
      log: (line) => log.push(line),
      now: () => clock,
      runner: {
        run: async (cmd: ToolCommand) => {
          over.during?.(root);
          const cwd = cmd.cwd ?? '';
          const top = [...applied.keys()].find((d) => cwd === d || cwd.startsWith(`${d}/`)) ?? '';
          const at = relative(top, cwd) || '.';
          const pass = relative(join(root, 'scratch'), top).split('/').slice(1).join('/');
          const args = cmd.command === 'sh' ? cmd.args.slice(1) : [cmd.command, ...cmd.args];
          const line = `${at} ${pass}: ${args.join(' ')}`;
          commands.push(line);
          limits.push(cmd.timeoutMs / MINUTE);
          const wanted = (over.needs?.(line) ?? 0) * MINUTE;
          const timedOut = wanted > cmd.timeoutMs;
          const durationMs = Math.min(wanted, cmd.timeoutMs);
          clock += durationMs;
          const bad = over.fails?.(line, applied.get(top) ?? []) === true;
          return {
            exitCode: timedOut ? null : bad ? 1 : 0,
            stdout: '',
            stderr: '',
            timedOut,
            truncated: false,
            durationMs,
          };
        },
      },
    });
    return {
      root,
      results,
      codes: results.map((p) => p.checks.map((c) => `${c.checkId} ${c.reasonCode}`).join(', ')),
      commands,
      limits,
      log,
      /** Patches applied in each scratch checkout. */
      applied: Object.fromEntries(
        [...applied]
          .slice(1)
          .map(([dir, patches]) => [relative(join(root, 'scratch'), dir), patches]),
      ),
    };
  };
  const OK = 'V8 OK, V9 OK, V10 OK';

  it('runs the scripts of each one in its directory, with its own fixes only, the root last', async () => {
    const out = await run([fix('a', 'web'), fix('b'), fix('c', 'api/v1'), fix('d', 'web')]);
    const steps = (at: string, install = 'npm ci --no-audit --no-fund') => [
      `${at} patched: ${install}`,
      `${at} patched: npm run build`,
      `${at} patched: npm run typecheck`,
      `${at} patched: npm test`,
    ];
    const own = 'npm ci --no-audit --no-fund --workspaces=false';
    expect(out.commands).toEqual([...steps('api/v1', own), ...steps('web', own), ...steps('.')]);
    expect(out.applied).toEqual({
      '0/patched': ['c'],
      '0/baseline': [],
      '1/patched': ['a', 'd'],
      '1/baseline': [],
      '2/patched': ['b'],
      '2/baseline': [],
    });
    expect(out.codes).toEqual([OK, OK, OK]);
    expect(out.log.filter((l) => l.startsWith('Project'))).toEqual([
      'Project: api/v1',
      'Project: web',
      'Project: repository root',
    ]);
  });

  it('returns the results in the order of the projects, not in the one they ran', async () => {
    const out = await run([fix('a', 'web'), fix('b'), fix('c', 'api')], {
      fails: (line) => line === 'web patched: npm test' || line === 'web retry: npm test',
      scripts: { '': {}, api: ALL, web: ALL },
    });
    expect(out.codes).toEqual([
      'V8 NO_BUILD_SCRIPT, V9 NO_TSCONFIG, V10 NO_TEST_SCRIPT',
      OK,
      'V8 OK, V9 OK, V10 REGRESSION',
    ]);
    // Only the project that failed is compared with its original code.
    expect(out.commands.filter((c) => c.includes('baseline'))).toHaveLength(3);
    expect(out.commands.every((c) => !c.includes('baseline') || c.startsWith('web '))).toBe(true);
  });

  it('checks a project again without the updates made for another package, and only that one', async () => {
    const parent = fix('parent', 'api', { updatedFor: 'bad@1.0.0' });
    const out = await run([fix('a', 'api'), fix('b'), parent], {
      fails: (line, applied) => line.endsWith('npm test') && applied.includes('parent'),
    });
    expect(out.codes).toEqual([OK, OK]);
    expect(out.results.map((p) => p.withoutParentUpdates)).toEqual([undefined, true]);
    const judged = applyDynamicRules([fix('a', 'api'), fix('b'), parent], out.results);
    expect(verdicts(judged.remediations)).toEqual({
      a: 'verified',
      b: 'verified',
      parent: 'DISCARD_COMBINED_REGRESSION',
    });
  });

  it('uses the configured commands in the root only', async () => {
    const verification = { buildCommand: 'make', testCommand: 'make check' };
    const out = await run([fix('a', 'api'), fix('b')], {
      verification,
      scripts: { '': {}, api: { build: 'b' } },
    });
    expect(out.commands.filter((c) => !c.includes('npm ci'))).toEqual([
      'api patched: npm run build',
      '. patched: make',
      '. patched: make check',
    ]);
    expect(out.codes).toEqual([
      'V8 OK, V9 NO_TSCONFIG, V10 OK',
      'V8 OK, V9 NO_TSCONFIG, V10 NO_TEST_SCRIPT',
    ]);
  });

  it('decides what to run in every project before any code runs', async () => {
    const out = await run([fix('a', 'api'), fix('b')], {
      during: (root) => {
        for (const p of ['', 'api/']) {
          writeFileSync(join(root, 'head', p, 'package.json'), project({ test: 'true' }));
        }
      },
    });
    expect(out.commands.filter((c) => c.endsWith('npm run build'))).toHaveLength(2);
  });

  it('reports a project without a lockfile and goes on with the others', async () => {
    const out = await run([fix('a', 'api'), fix('b')], { withoutLock: [''] });
    expect(out.codes).toEqual(['V8 NO_NPM_PROJECT, V9 NO_NPM_PROJECT, V10 NO_NPM_PROJECT', OK]);
    expect(out.results[0]?.checks.every((c) => c.status === 'Not Run')).toBe(true);
  });

  it('removes the checkouts of a project before the next one', async () => {
    const out = await run([fix('a', 'api'), fix('b')]);
    expect(existsSync(join(out.root, 'scratch/0'))).toBe(false);
    expect(existsSync(join(out.root, 'scratch/1/patched'))).toBe(true);
  });

  it('writes the names of directories without letting them act as commands', () => {
    expect(projectLabel('')).toBe('repository root');
    expect(projectLabel('packages/app')).toBe('packages/app');
    expect(projectLabel('a\n::error::b')).toBe('a | ::error::b');
    expect(projectLabel('##[error]b')).not.toContain('##[');
  });

  describe('sharing verification.timeoutMinutes', () => {
    const three = [fix('a', 'api'), fix('b', 'web'), fix('c')];

    it('gives each one an equal part of what is left, half of it for the fixes', async () => {
      const out = await run(three, {
        scripts: { api: { test: 'v' }, web: { test: 'v' }, '': { test: 'v' } },
        // 15 minutes: api may use 5 and needs 1; web may use 7 and needs 1; the root gets 13.
        needs: (line) => (line.endsWith('npm test') ? 1 : 0),
      });
      expect(out.limits).toEqual([2.5, 2.5, 3.5, 3.5, 6.5, 6.5]);
      expect(out.codes.every((c) => c.endsWith('V10 OK'))).toBe(true);
    });

    it('never lets one take the part of the others', async () => {
      const out = await run(three, {
        scripts: { api: { test: 'v' }, web: { test: 'v' }, '': { test: 'v' } },
        needs: (line) => (line.startsWith('api') && line.endsWith('npm test') ? 60 : 0),
      });
      // api uses its 5 minutes in two passes; 10 are left for the other two.
      expect(out.codes.map((c) => c.split(', ')[2])).toEqual(['V10 OK', 'V10 TIMEOUT', 'V10 OK']);
      expect(out.limits.slice(-4)).toEqual([2.5, 2.5, 5, 5]);
    });

    it('is the whole time when there is a single project, whichever it is', async () => {
      for (const dir of ['', 'api']) {
        const out = await run([fix('a', dir)], { scripts: { [dir]: {} } });
        expect(out.limits).toEqual([7.5]);
      }
    });
  });
});

describe('Rule R with several projects', () => {
  const fixes = [
    fix('api-patch', 'api'),
    fix('root-patch'),
    fix('api-minor', 'api', MINOR),
    fix('root-minor', '', MINOR),
  ];
  const all = (value: string) => Object.fromEntries(fixes.map((r) => [r.id, value]));

  it('a regression only discards the fixes of its project', () => {
    const out = applyDynamicRules(fixes, [PASSED, REGRESSION]);
    expect(verdicts(out.remediations)).toEqual({
      ...all('verified'),
      'api-patch': 'DISCARD_COMBINED_REGRESSION',
      'api-minor': 'DISCARD_COMBINED_REGRESSION',
    });
    // The chain keeps its order, which is the one the commits are made in.
    expect(out.remediations.map((r) => r.id)).toEqual(fixes.map((r) => r.id));
    expect(
      out.combinedVerification.map((v) => `${v.projectDir ?? '.'} ${v.checkId} ${v.reasonCode}`),
    ).toEqual([
      '. V8 OK',
      '. V9 NO_TSCONFIG',
      '. V10 OK',
      'api V8 OK',
      'api V9 NO_TSCONFIG',
      'api V10 REGRESSION',
    ]);
  });

  it('a minor step needs the build and the tests of its own project', () => {
    expect(verdicts(applyDynamicRules(fixes, [PASSED, PASSED]).remediations)).toEqual(
      all('verified'),
    );
    const out = applyDynamicRules(fixes, [UNTESTED, PASSED]);
    expect(verdicts(out.remediations)).toEqual({
      ...all('verified'),
      'root-minor': 'DISCARD_VERIFICATION_NOT_RUN',
    });
    const minor = out.remediations.find((r) => r.id === 'api-minor');
    expect(minor?.verification.map((v) => `${v.checkId} ${v.status} ${v.mandatory}`)).toEqual([
      'V1 Passed true',
      'V8 Passed true',
      'V10 Passed true',
    ]);
  });

  it('dropping a minor step says nothing about the other projects', () => {
    const later = fix('web-late', 'web');
    const out = applyDynamicRules([...fixes, later], [PASSED, BASELINE, PASSED]);
    expect(verdicts(out.remediations)).toEqual({
      ...all('verified'),
      'api-minor': 'DISCARD_VERIFICATION_FAILED',
      'web-late': 'verified',
    });
    const v8 = out.combinedVerification.filter((v) => v.checkId === 'V8');
    expect(v8.map((v) => `${v.projectDir ?? '.'} ${v.reasonCode}`)).toEqual([
      '. OK',
      'api VERIFIED_ON_DIFFERENT_SET',
      'web OK',
    ]);
  });

  it('leaves alone what was already discarded, whose project was not checked', () => {
    const gone: Remediation = {
      ...fix('gone', 'aaa'),
      status: 'discarded',
      discardCode: 'DISCARD_NEW_FINDING_INTRODUCED',
    };
    const out = applyDynamicRules([gone, ...fixes], [PASSED, REGRESSION]);
    expect(out.remediations[0]).toBe(gone);
    expect(verdicts(out.remediations)).toMatchObject({
      'root-patch': 'verified',
      'api-patch': 'DISCARD_COMBINED_REGRESSION',
    });
  });

  it('without results, no project has been checked', () => {
    const out = applyDynamicRules(fixes);
    expect(verdicts(out.remediations)).toMatchObject({
      'api-patch': 'verified',
      'api-minor': 'DISCARD_VERIFICATION_NOT_RUN',
      'root-minor': 'DISCARD_VERIFICATION_NOT_RUN',
    });
    expect(out.combinedVerification.map((v) => v.reasonCode)).toEqual(
      Array(6).fill('DYNAMIC_VERIFICATION_NOT_AVAILABLE'),
    );
  });
});

describe('publish', () => {
  const publish = async (projects: ProjectChecks[]) => {
    const dir = mkdtempSync(join(tmpdir(), 're-proj-pub-'));
    const fixes = [fix('a'), fix('b', 'api'), { ...fix('c', 'web'), status: 'discarded' as const }];
    const candidates: CandidatesArtifact = {
      schemaVersion: '1.0.0',
      headSha: SHA_A,
      remediations: fixes,
      combinedVerification: pendingDynamicChecks(),
      manifest: buildManifest(fixes),
    };
    await writeArtifact(dir, ARTIFACT_FILES.analysis, 'analysis', analysis());
    await writeArtifact(dir, ARTIFACT_FILES.candidates, 'candidates', candidates);
    await writeArtifact(dir, ARTIFACT_FILES['dynamic-results'], 'dynamic-results', {
      schemaVersion: '1.0.0',
      headSha: SHA_A,
      combinedPatchSha256: candidates.manifest.combinedPatchSha256,
      projects,
    });
    const env = {
      INPUT_MODE: 'publish',
      'INPUT_ARTIFACT-DIR': dir,
      'INPUT_DYNAMIC-DIR': dir,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_RUN_ID: '42',
      GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
      RE_ANALYSIS_SHA256: sha256Hex(readFileSync(join(dir, ARTIFACT_FILES.analysis))),
      RE_CANDIDATES_SHA256: sha256Hex(readFileSync(join(dir, ARTIFACT_FILES.candidates))),
    };
    const lines: string[] = [];
    const code = await main(env, { log: createLogger((l) => lines.push(l)) });
    const path = join(dir, ARTIFACT_FILES['remediation-run']);
    const record = existsSync(path)
      ? (JSON.parse(readFileSync(path, 'utf8')) as RunRecord)
      : undefined;
    return { code, record, log: lines.join('\n') };
  };

  it('applies the results of each project and counts the time of all of them', async () => {
    const long = { checks: PASSED.checks.map((c) => ({ ...c, durationMs: 19_500 })) };
    const { code, record } = await publish([long, REGRESSION]);
    expect(code).toBe(0);
    expect(schemaErrors('remediation-run', record)).toEqual([]);
    expect(verdicts(record?.remediations ?? [])).toMatchObject({
      a: 'verified',
      b: 'DISCARD_COMBINED_REGRESSION',
    });
    // 58.5 seconds in the root and 3 in the other project: over a minute only together.
    expect(record?.cost.actionsMinutesByJob['verify-dynamic']).toBe(2);
  });

  it.each([
    ['fewer', [PASSED]],
    ['more', [PASSED, PASSED, PASSED]],
  ])('rejects results about %s projects than the ones with fixes', async (_, projects) => {
    const { code, record, log } = await publish(projects);
    expect(code).toBe(1);
    expect(record).toBeUndefined();
    expect(log).toContain('ARTIFACT_SCHEMA_INVALID');
  });
});

describe('the report', () => {
  const report = (fixes: Remediation[], projects: ProjectChecks[]) => {
    const run: RunRecord = {
      ...buildRunRecord({
        analysis: analysis(),
        publication: { status: 'comment-created', commentId: 9 },
        nodeVersion: '22.11.0',
        finishedAt: '2026-12-18T00:02:00.000Z',
      }),
      ...applyDynamicRules(fixes, projects),
    };
    expect(schemaErrors('remediation-run', run)).toEqual([]);
    return { comment: renderComment(run), body: renderPullRequestBody(run, 7) };
  };
  const checks = 'V8 Install and build: Passed · V9 Typecheck: Not Applicable · V10 Tests: ';

  it('is the same as ever when only the root has fixes', () => {
    const { comment, body } = report([fix('a')], [UNTESTED]);
    expect(comment).toContain(
      `**Dynamic verification** (all fixes together, Node.js 22.11.0): ${checks}Not Run (\`NO_TEST_SCRIPT\`)`,
    );
    expect(comment).toContain('- V10 did not run (`NO_TEST_SCRIPT`).');
    expect(body).toContain('| Check | `a@1.0.1` | Combined |');
    expect(body).toContain('On the combined fixes, V8 Install and build passed.');
    expect(comment + body).not.toContain(ROOT);
  });

  it('names the project when it is another one', () => {
    const { comment, body } = report([fix('a', 'api')], [BASELINE]);
    expect(comment).toContain(
      `**Dynamic verification** (all fixes together in \`api\`, Node.js 22.11.0): ${checks}Failed (\`BASELINE_ALREADY_FAILING\`)`,
    );
    expect(comment).toContain('- V10 Tests in `api` fails with and without the fixes');
    expect(comment).not.toContain('are not built or tested');
    expect(body).toContain('| Check | `a@1.0.1` | Combined: `api` |');
    expect(body).toContain('On the combined fixes of `api`, V8 Install and build passed.');
  });

  it('gives the results of each project when there are several', () => {
    const { comment, body } = report([fix('a'), fix('b', 'api')], [PASSED, UNTESTED]);
    expect(comment).toContain(
      [
        '**Dynamic verification** (each project with its own fixes, Node.js 22.11.0):',
        '',
        `- Repository root: ${checks}Passed`,
        `- \`api\`: ${checks}Not Run (\`NO_TEST_SCRIPT\`)`,
      ].join('\n'),
    );
    expect(comment).toContain('- V10 did not run in `api` (`NO_TEST_SCRIPT`).');
    expect(body).toContain(
      '| Check | `a@1.0.1` | `b@1.0.1` | Combined: Repository root | Combined: `api` |',
    );
    expect(body).toContain('| V10 Tests | — | — | Passed | Not Run (`NO_TEST_SCRIPT`) |');
    expect(body).toContain(
      `On the combined fixes of ${ROOT}, V8 Install and build, V10 Tests passed. On the combined fixes of \`api\`, V8 Install and build passed.`,
    );
    const other = report([fix('a'), fix('b', 'api')], [UNTESTED, PASSED]).comment;
    expect(other).toContain(`- V10 did not run in ${ROOT} (\`NO_TEST_SCRIPT\`).`);
  });

  it('does not say where a check of a single fix, made before these, did not run', () => {
    const pending = fix('b', 'api');
    const [v1] = pending.verification;
    const unread = {
      ...v1,
      checkId: 'V6',
      status: 'Not Run',
      reasonCode: 'TIMEOUT',
      mandatory: false,
    } as const;
    const one = { ...pending, verification: [...pending.verification, unread] } as Remediation;
    const { comment } = report([fix('a'), one], [PASSED, PASSED]);
    expect(comment).toContain('- V6 did not run (`TIMEOUT`).');
  });

  it('leaves a project that lost its fixes out of the pull request, not out of the comment', () => {
    const { comment, body } = report([fix('a'), fix('b', 'api')], [PASSED, REGRESSION]);
    expect(comment).toContain(`- \`api\`: ${checks}Failed (\`REGRESSION\`)`);
    expect(body).toContain('| Check | `a@1.0.1` | Combined |');
    expect(body).not.toContain('api');
  });

  it('says that a check passed without an update only if its project kept something', () => {
    const parent = fix('parent', 'api', { updatedFor: 'bad@1.0.0' });
    const without = 'The checks passed only without the update of `parent`.';
    const kept = report(
      [fix('a'), fix('b', 'api'), parent],
      [PASSED, { ...PASSED, withoutParentUpdates: true }],
    );
    expect(kept.comment).toContain(without);
    const lost = report([fix('a'), fix('b', 'api'), parent], [PASSED, REGRESSION]);
    expect(lost.comment).not.toContain(without);
  });
});

describe('the Node.js version', () => {
  const find = (files: Record<string, string>, ...projects: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 're-node-'));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return nodeVersionFile(dir, projects);
  };
  const engines = (node: unknown): string => JSON.stringify({ engines: { node } });

  it('is the one of the root, in the order it always had', async () => {
    const files = { '.nvmrc': '22', '.node-version': '20', 'package.json': engines('>=18') };
    expect(await find(files, '')).toBe('.nvmrc');
    expect(await find({ '.node-version': '20', 'package.json': engines('>=18') }, '')).toBe(
      '.node-version',
    );
    expect(await find({ 'package.json': engines('>=18') }, '')).toBe('package.json');
  });

  it('is empty when nothing usable declares it', async () => {
    expect(await find({}, '')).toBe('');
    expect(await find({}, 'api')).toBe('');
    for (const text of [engines(18), engines(' '), '{}', 'null', '{']) {
      expect(await find({ 'package.json': text }, ''), text).toBe('');
    }
    expect(await find({ '.nvmrc/file': '' }, '')).toBe('');
  });

  it('is the closest one above another project', async () => {
    const files = { '.nvmrc': '22', 'a/b/package.json': engines('>=18') };
    expect(await find(files, 'a/b')).toBe('a/b/package.json');
    expect(await find(files, 'a')).toBe('.nvmrc');
    expect(await find({ ...files, 'a/.nvmrc': '20' }, 'a/c')).toBe('a/.nvmrc');
  });

  it('serves all the projects: the root decides, unless it declares none', async () => {
    const files = { '.nvmrc': '22', 'api/.nvmrc': '20', 'web/.nvmrc': '18' };
    expect(await find(files, '', 'api', 'web')).toBe('.nvmrc');
    expect(await find(files, 'api', 'web')).toBe('api/.nvmrc');
    expect(await find({ 'web/.nvmrc': '18' }, '', 'api', 'web')).toBe('web/.nvmrc');
  });
});
