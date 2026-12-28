import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OsvScannerAnalyzer } from '../../src/analyzers/index.ts';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import type { DependencyFacts, DependencyPlan, Finding } from '../../src/domain/index.ts';
import { ProcessToolRunner, Workspace } from '../../src/execution/index.ts';
import type { ToolCommand, ToolResult, ToolRunner } from '../../src/execution/index.ts';
import { judgeLanded } from '../../src/pipeline/dependencies.ts';
import { settleChain } from '../../src/pipeline/verify-static.ts';
import { DependencyRemediator } from '../../src/remediation/index.ts';
import type { ChainOutcome, ChainStep } from '../../src/remediation/index.ts';
import { createLogger, sha256Hex, stableStringify } from '../../src/shared/index.ts';
import { analysis } from '../helpers/records.ts';
import { buildRepo, lockWith } from '../helpers/repo-builder.ts';

/** Which version the engine proposes when the minimal clean one does not work out (ADR-048). */

const day = (n: number): string => new Date(Date.UTC(2026, 0, n)).toISOString();

/** What the registry and OSV know: version → day of publication and flags. */
type Releases = Record<string, { day: number; vulnerable?: true; deprecated?: true }>;

const planOf = (packageName: string, over: Partial<DependencyPlan> = {}): DependencyPlan => ({
  kind: 'dependency',
  packageName,
  lockfilePath: 'package-lock.json',
  projectDir: '',
  from: '1.0.0',
  to: '1.0.1',
  jump: 'patch',
  direct: true,
  style: 'exact',
  advisories: [`GHSA-${packageName}`],
  publishedAt: day(1),
  ...over,
});
const step = (packageName: string, over: Partial<DependencyPlan> = {}): ChainStep => ({
  plan: planOf(packageName, over),
  findingIds: [packageName],
});

interface World {
  /** Installed versions, by path under `node_modules/`. */
  readonly lock: Record<string, string>;
  readonly releases?: Record<string, Releases>;
  /** Paths and versions an update of `name` to `wanted` writes; an error code when npm fails. */
  readonly update: (
    name: string,
    wanted: string,
    before: string,
  ) => Record<string, string> | string;
  /** Advisories of a package version. */
  readonly advisories?: (name: string, version: string) => string[];
  readonly newestDay?: number;
}

function world(w: World) {
  const names = [...new Set(Object.keys(w.lock).map((p) => p.split('node_modules/').pop() ?? ''))];
  const files = lockWith(Object.fromEntries(names.map((n) => [n, '1.0.0'])));
  const doc = JSON.parse(files['package-lock.json']);
  doc.packages = {
    '': doc.packages[''],
    ...Object.fromEntries(
      Object.entries(w.lock).map(([path, version]) => [`node_modules/${path}`, { version }]),
    ),
  };
  const repo = buildRepo('dep-vulnerable', {
    headFiles: { ...files, 'package-lock.json': JSON.stringify(doc, null, 2) },
  });
  const real = new ProcessToolRunner();
  const updates: string[] = [];
  const warnings: string[] = [];
  const runner: ToolRunner = {
    async run(cmd: ToolCommand): Promise<ToolResult> {
      if (cmd.command !== 'npm') return real.run(cmd);
      const done = { stderr: '', timedOut: false, truncated: false, durationMs: 1, exitCode: 0 };
      const [verb, target = '', field] = cmd.args;
      if (verb === 'ls') return { ...done, stdout: '{}' };
      const [name = '', wanted = ''] = target.split('@');
      if (verb === 'view') {
        const known = w.releases?.[name];
        if (!known) return { ...done, stdout: '', stderr: 'npm error code E404', exitCode: 1 };
        const view =
          field === 'time'
            ? Object.fromEntries(Object.entries(known).map(([v, r]) => [v, day(r.day)]))
            : Object.entries(known).map(([version, r]) => ({
                version,
                ...(r.deprecated ? { deprecated: 'old' } : {}),
              }));
        return { ...done, stdout: JSON.stringify(field === 'time' ? [view] : view) };
      }
      const before = cmd.args.find((a) => a.startsWith('--before='))?.slice(9) ?? '';
      updates.push(target);
      const set = w.update(name, wanted, before);
      if (typeof set === 'string') {
        return { ...done, stdout: '', stderr: `npm error code ${set}\n`, exitCode: 1 };
      }
      const file = join(cmd.cwd as string, 'package-lock.json');
      const lock = JSON.parse(readFileSync(file, 'utf8'));
      for (const [path, version] of Object.entries(set)) {
        lock.packages[`node_modules/${path}`] = { version };
      }
      writeFileSync(file, JSON.stringify(lock, null, 2));
      return { ...done, stdout: '' };
    },
  };
  const fetchImpl = (async (_: string, init: { body: string }) => {
    const { queries } = JSON.parse(init.body) as {
      queries: { package: { name: string }; version: string }[];
    };
    const results = queries.map((q) =>
      w.releases?.[q.package.name]?.[q.version]?.vulnerable ? { vulns: [{ id: 'x' }] } : {},
    );
    return new Response(JSON.stringify({ results }));
  }) as unknown as typeof fetch;
  const remediator = new DependencyRemediator({
    runner,
    neutralDir: tmpdir(),
    fetchImpl,
    newestReleaseMs: () => Date.parse(day(w.newestDay ?? 1000)),
  });
  const finding = (name: string, version: string, ids: string[]): Finding => ({
    id: name,
    category: 'security.dependency.vulnerable',
    severity: 'medium',
    source: { analyzerId: 'osv-scanner', ruleId: ids[0] ?? '', toolVersion: '0' },
    location: {
      lockfilePath: 'package-lock.json',
      packageName: name,
      version,
      direct: false,
      dependencyPath: [name],
    },
    title: '',
    message: '',
    evidence: {
      advisories: ids.map((id) => ({ id, aliases: [], fixedVersions: [] })),
      redacted: false,
    },
    remediable: null,
    deltaStatus: 'new',
    revision: { sha: 'a'.repeat(40), role: 'head' },
  });
  const osv = {
    analyze: async ({ workspaceDir }: { workspaceDir: string }) => {
      const lock = JSON.parse(readFileSync(join(workspaceDir, 'package-lock.json'), 'utf8')) as {
        packages: Record<string, { version: string }>;
      };
      const installed = new Set(
        Object.entries(lock.packages)
          .filter(([path]) => path !== '')
          .map(([path, p]) => `${path.split('node_modules/').pop()}@${p.version}`),
      );
      return {
        status: 'completed',
        findings: [...installed].flatMap((key) => {
          const [name = '', version = ''] = key.split('@');
          const ids = w.advisories?.(name, version) ?? [];
          return ids.length > 0 ? [finding(name, version, ids)] : [];
        }),
      };
    },
  } as unknown as OsvScannerAnalyzer;
  const head = new Workspace(repo.dir, runner);
  const root = dirname(repo.dir);

  /** Builds the chain and settles it as the `verify-static` job does. */
  const settled = async (
    steps: ChainStep[],
    clock: () => number = () => 0,
    others: string[] = [],
  ) => {
    const built = await remediator.buildChain(head, join(root, 'chain'), repo.headSha, steps);
    const initial = built.flatMap((o) => (o.ok ? [o.remediation] : []));
    expect(initial).toHaveLength(steps.length);
    updates.length = 0;
    const base = analysis();
    return settleChain(
      {
        log: createLogger((l) => l.includes('warning') && warnings.push(l)),
        now: () => new Date(clock()),
        runner,
      },
      {
        ...base,
        mode: 'FULL',
        effectiveConfig: DEFAULT_CONFIG,
        config: {
          ...base.config,
          effectiveHash: `sha256:${sha256Hex(stableStringify(DEFAULT_CONFIG))}`,
        },
        pullRequest: { ...base.pullRequest, headSha: repo.headSha },
        findings: {
          ...base.findings,
          new: [...steps.map((s) => s.plan.packageName), ...others].map((n) =>
            finding(n, '1.0.0', [`GHSA-${n}`]),
          ),
        },
      },
      initial,
      { head, osv, remediator, tmp: root },
    );
  };
  const settle = async (steps: ChainStep[], clock?: () => number) =>
    (await settled(steps, clock)).map((r) => {
      const plan = r.plan as DependencyPlan;
      return `${plan.packageName}@${plan.to} ${r.discardCode ?? r.status}`;
    });
  /** The findings a fix is credited with, when `other` is vulnerable too. */
  const credited = async (fix: ChainStep, other: string) =>
    (await settled([fix], undefined, [other]))[0]?.findingIds;
  const build = (steps: ChainStep[]) =>
    remediator.buildChain(head, join(root, 'chain'), repo.headSha, steps);
  return { repo, updates, warnings, settled, settle, credited, build };
}

const own = (name: string, version: string): string[] =>
  version === '1.0.0' ? [`GHSA-${name}`] : [];

describe('V7: what counts as a new vulnerability', () => {
  const verdict = async (
    lock: Record<string, string>,
    set: Record<string, string>,
    advisories: (name: string, version: string) => string[],
  ) => {
    const w = world({ lock, update: () => ({ main: '1.0.1', ...set }), advisories });
    return (await w.settle([step('main')]))[0];
  };
  const both = (name: string, version: string): string[] =>
    name === 'dep' ? ['GHSA-dep'] : own(name, version);

  it('is not an advisory the package already had in another version', async () => {
    expect(await verdict({ main: '1.0.0', dep: '2.0.0' }, { dep: '2.1.0' }, both)).toBe(
      'main@1.0.1 verified',
    );
  });

  it('is one more vulnerable version of the package', async () => {
    expect(
      await verdict({ main: '1.0.0', dep: '2.0.0' }, { 'main/node_modules/dep': '2.1.0' }, both),
    ).toBe('main@1.0.1 DISCARD_NEW_FINDING_INTRODUCED');
  });

  it('is an advisory the package did not have, even if it loses another', async () => {
    expect(
      await verdict({ main: '1.0.0', dep: '2.0.0' }, { dep: '2.1.0' }, (name, version) =>
        name === 'dep' ? [`GHSA-${version}`] : own(name, version),
      ),
    ).toBe('main@1.0.1 DISCARD_NEW_FINDING_INTRODUCED');
  });

  it('names only the versions that were not there before', async () => {
    const w = world({
      lock: { main: '1.0.0', dep: '2.0.0' },
      update: () => ({ main: '1.0.1', 'main/node_modules/dep': '2.1.0' }),
      advisories: both,
    });
    const [fix] = await w.settled([step('main')]);
    const v7 = fix?.verification.find((v) => v.checkId === 'V7');
    expect(v7?.evidence.summary).toBe('New: package-lock.json|dep@2.1.0|GHSA-dep');
  });

  it('does not let a fix pass that leaves the package with its advisory', async () => {
    const stays = (name: string): string[] => (name === 'main' ? ['GHSA-main'] : []);
    expect(await verdict({ main: '1.0.0' }, {}, stays)).toBe(
      'main@1.0.1 DISCARD_VERIFICATION_FAILED',
    );
    // One copy reaches the target and the other one a version that is no better.
    const lock = { main: '1.0.0', 'p/node_modules/main': '1.0.0' };
    const nested = (name: string, version: string): string[] =>
      version === '1.0.1' ? [] : stays(name);
    expect(await verdict(lock, { 'p/node_modules/main': '1.5.0' }, nested)).toBe(
      'main@1.0.1 DISCARD_VERIFICATION_FAILED',
    );
    // The version is still in one place, even if the advisory affects fewer versions than before.
    const three = { main: '1.0.0', 'p/node_modules/main': '1.0.0', 'q/node_modules/main': '2.0.0' };
    expect(await verdict(three, { 'q/node_modules/main': '1.0.1' }, nested)).toBe(
      'main@1.0.1 DISCARD_VERIFICATION_FAILED',
    );
    // An advisory that the scan no longer gives for any version is gone.
    expect(await verdict({ main: '1.0.0' }, {}, () => [])).toBe('main@1.0.1 verified');
    // A copy that was already vulnerable before is another matter.
    const other = { main: '1.0.0', 'p/node_modules/main': '2.0.0' };
    expect(await verdict(other, { 'p/node_modules/main': '2.1.0' }, nested)).toBe(
      'main@1.0.1 verified',
    );
  });

  it('is an advisory that another package already had', async () => {
    const shared = (name: string, version: string): string[] =>
      name === 'main' ? own(name, version) : version === '3.0.0' ? [] : ['GHSA-shared'];
    expect(
      await verdict({ main: '1.0.0', dep: '2.0.0', other: '3.0.0' }, { other: '3.0.1' }, shared),
    ).toBe('main@1.0.1 DISCARD_NEW_FINDING_INTRODUCED');
  });
});

it('credits no package that only moved to another vulnerable version', async () => {
  const credited = async (to: string) => {
    const w = world({
      lock: { main: '1.0.0', dep: '1.0.0' },
      update: () => ({ main: '1.0.1', dep: to }),
      advisories: (name, version) =>
        version === '1.0.0' || (version === '1.0.1' && name === 'dep') ? [`GHSA-${name}`] : [],
    });
    return w.credited(step('main'), 'dep');
  };
  expect(await credited('1.0.1')).toEqual(['main']);
  expect(await credited('1.0.2')).toEqual(['dep', 'main']);
});

describe('a fix that brings a new vulnerability', () => {
  const MAIN: Releases = {
    '1.0.1': { day: 1 },
    '1.0.2': { day: 2, vulnerable: true },
    '1.0.3': { day: 3 },
    '1.0.4': { day: 4, deprecated: true },
    '1.0.5': { day: 5 },
    '1.0.6-rc.1': { day: 5 },
    '1.1.0': { day: 5 },
    '1.0.7': { day: 900 },
  };
  /** `companion` follows `main` and is vulnerable next to every version in `bad`. */
  const paired = (bad: string[], over: Partial<World> = {}) =>
    world({
      lock: { main: '1.0.0', companion: '1.0.0', other: '1.0.0' },
      releases: { main: MAIN },
      newestDay: 100,
      update: (name, wanted) =>
        name === 'main' ? { main: wanted, companion: wanted } : { [name]: '1.0.1' },
      advisories: (name, version) =>
        name === 'companion' ? (bad.includes(version) ? ['GHSA-new'] : []) : own(name, version),
      ...over,
    });

  it('is tried once more with the newest version of the same jump', async () => {
    const w = paired(['1.0.1']);
    expect(await w.settle([step('main'), step('other')])).toEqual([
      'main@1.0.5 verified',
      'other@1.0.1 verified',
    ]);
    expect(w.updates).toEqual(['main@1.0.5', 'other@1.0.1']);
  });

  it('is reported as it was when the newer version fails too', async () => {
    const w = paired(['1.0.1', '1.0.5']);
    expect(await w.settle([step('main'), step('other')])).toEqual([
      'other@1.0.1 verified',
      'main@1.0.1 DISCARD_NEW_FINDING_INTRODUCED',
    ]);
    const alone = paired(['1.0.1', '1.0.5']);
    expect(await alone.settle([step('main')])).toEqual([
      'main@1.0.1 DISCARD_NEW_FINDING_INTRODUCED',
    ]);
  });

  it('is reported as it was when npm cannot install the newer version', async () => {
    const w = paired(['1.0.1'], {
      update: (name, wanted) =>
        name !== 'main'
          ? { [name]: '1.0.1' }
          : wanted === '1.0.5'
            ? 'ERESOLVE'
            : { main: wanted, companion: wanted },
    });
    expect(await w.settle([step('main'), step('other')])).toEqual([
      'other@1.0.1 verified',
      'main@1.0.1 DISCARD_NEW_FINDING_INTRODUCED',
    ]);
  });

  it('does not use up the limit of size when its newer version is too large', async () => {
    const large = Object.fromEntries(
      Array.from({ length: 12_000 }, (_, i) => [`main/node_modules/filler-${i}`, '1.0.0']),
    );
    const w = paired(['1.0.1'], {
      update: (name, wanted) =>
        name === 'main'
          ? { main: wanted, companion: wanted, ...(wanted === '1.0.5' ? large : {}) }
          : { [name]: '1.0.1' },
    });
    expect(await w.settle([step('main'), step('other')])).toEqual([
      'other@1.0.1 verified',
      'main@1.0.1 DISCARD_NEW_FINDING_INTRODUCED',
    ]);
  }, 20_000);

  it('is reported once when another fix is discarded after it', async () => {
    const w = world({
      lock: { main: '1.0.0', companion: '1.0.0', other: '1.0.0', friend: '1.0.0', third: '1.0.0' },
      releases: { main: MAIN },
      newestDay: 100,
      update: (name, wanted) => {
        if (name === 'main')
          return wanted === '1.0.5' ? 'ERESOLVE' : { main: wanted, companion: wanted };
        return name === 'other' ? { other: '1.0.1', friend: '1.0.1' } : { [name]: '1.0.1' };
      },
      advisories: (name, version) =>
        ['companion', 'friend'].includes(name)
          ? version === '1.0.1'
            ? ['GHSA-new']
            : []
          : own(name, version),
    });
    expect(await w.settle([step('main'), step('other'), step('third')])).toEqual([
      'third@1.0.1 verified',
      'main@1.0.1 DISCARD_NEW_FINDING_INTRODUCED',
      'other@1.0.1 DISCARD_NEW_FINDING_INTRODUCED',
    ]);
  }, 20_000);

  describe('and whose newer version does the work of another fix', () => {
    // From 1.0.5 on, `main` brings the fixed version of `other` along.
    const covering = (bad: string[]) =>
      paired(bad, {
        update: (name, wanted) =>
          name === 'main'
            ? { main: wanted, companion: wanted, ...(wanted === '1.0.5' ? { other: '1.0.1' } : {}) }
            : { [name]: '1.0.1' },
      });

    it('is credited with it', async () => {
      const w = covering(['1.0.1']);
      const out = await w.settled([step('main'), step('other')]);
      expect(out.map((r) => [r.status, r.findingIds])).toEqual([['verified', ['main', 'other']]]);
      expect(w.warnings).toEqual([]);
    });

    it('does not take the other fix with it when it fails', async () => {
      expect(await covering(['1.0.1', '1.0.5']).settle([step('main'), step('other')])).toEqual([
        'other@1.0.1 verified',
        'main@1.0.1 DISCARD_NEW_FINDING_INTRODUCED',
      ]);
    });
  });

  it('says so in the log when another fix does not apply next to the newer version', async () => {
    const updated: string[] = [];
    const w = paired(['1.0.1'], {
      update: (name, wanted) => {
        updated.push(wanted);
        if (name === 'main') return { main: wanted, companion: wanted };
        return updated.includes('1.0.5') ? 'ERESOLVE' : { [name]: '1.0.1' };
      },
    });
    expect(await w.settle([step('main'), step('other')])).toEqual(['main@1.0.5 verified']);
    expect(w.warnings).toEqual([
      expect.stringContaining(
        'The fix of other was left out: npm could not carry out the update: code ERESOLVE.',
      ),
    ]);
  });

  it('is not retried without a newer version, without the registry, or late in the job', async () => {
    const expected = ['main@1.0.1 DISCARD_NEW_FINDING_INTRODUCED'];
    const latest = paired(['1.0.1'], { releases: { main: { '1.0.1': { day: 1 } } } });
    expect(await latest.settle([step('main')])).toEqual(expected);
    expect(latest.updates).toEqual([]);
    const offline = paired(['1.0.1'], { releases: {} });
    expect(await offline.settle([step('main')])).toEqual(expected);
    let clock = 0;
    const late = paired(['1.0.1']);
    expect(await late.settle([step('main')], () => (clock += 5 * 60_000))).toEqual(expected);
    expect(late.updates).toEqual([]);
  });

  it('is not retried when it was discarded for another reason', async () => {
    const w = paired([], { advisories: (name) => (name === 'main' ? ['GHSA-main'] : []) });
    expect(await w.settle([step('main')])).toEqual(['main@1.0.1 DISCARD_VERIFICATION_FAILED']);
    expect(w.updates).toEqual([]);
  });

  it('several of them are all settled', async () => {
    const names = ['a', 'b', 'c'];
    const w = world({
      lock: Object.fromEntries(
        names.flatMap((n) => [
          [n, '1.0.0'],
          [`${n}x`, '1.0.0'],
        ]),
      ),
      releases: Object.fromEntries(names.map((n) => [n, MAIN])),
      newestDay: 100,
      update: (name, wanted) => ({ [name]: wanted, [`${name}x`]: wanted }),
      advisories: (name, version) =>
        name.endsWith('x') ? (version === '1.0.0' ? [] : [`GHSA-${name}`]) : own(name, version),
    });
    expect(await w.settle(names.map((n) => step(n)))).toEqual(
      names.map((n) => `${n}@1.0.1 DISCARD_NEW_FINDING_INTRODUCED`),
    );
  }, 20_000);
});

describe('npm going to another version than the target', () => {
  const transitive = { direct: false, style: 'in-range', to: '1.0.2' } as const;
  const land = async (
    versions: Record<string, string>,
    releases: Releases | undefined,
    lock: Record<string, string> = { main: '1.0.0' },
  ) => {
    const w = world({
      lock,
      ...(releases ? { releases: { main: releases } } : {}),
      update: () => versions,
    });
    const [out] = await w.build([step('main', transitive)]);
    expect(out).toMatchObject({ ok: false, code: 'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE' });
    return out?.ok === false ? out.landed : undefined;
  };

  it('is noted when that version is clean', async () => {
    expect(await land({ main: '1.1.0' }, { '1.1.0': { day: 1 } })).toMatchObject({
      from: '1.0.0',
      to: '1.1.0',
      jump: 'minor',
      publishedAt: day(1),
    });
    expect(await land({ main: '1.0.3' }, { '1.0.3': { day: 1 } })).toMatchObject({ jump: 'patch' });
  });

  it('is not when that version is no better, or a major step', async () => {
    expect(
      await land({ main: '1.1.0' }, { '1.1.0': { day: 1, vulnerable: true } }),
    ).toBeUndefined();
    expect(
      await land({ main: '1.1.0' }, { '1.1.0': { day: 1, deprecated: true } }),
    ).toBeUndefined();
    expect(await land({ main: '2.0.0' }, { '2.0.0': { day: 1 } })).toBeUndefined();
    expect(await land({ main: '1.1.0' }, undefined)).toBeUndefined();
    expect(await land({ main: '1.0.0' }, { '1.1.0': { day: 1 } })).toBeUndefined();
  });

  it('is not when the vulnerable version stays, or the other one was already there', async () => {
    const lock = { main: '1.0.0', 'p/node_modules/main': '1.0.0' };
    expect(await land({ main: '1.1.0' }, { '1.1.0': { day: 1 } }, lock)).toBeUndefined();
    const other = { main: '1.0.0', 'p/node_modules/main': '1.1.0' };
    expect(await land({ main: '0.9.0' }, { '1.1.0': { day: 1 } }, other)).toBeUndefined();
  });

  describe('is judged by the policy', () => {
    const facts = (over: Partial<DependencyFacts> = {}): ReadonlyMap<string, DependencyFacts> =>
      new Map([
        [
          'main',
          {
            packageName: 'main',
            from: '1.0.0',
            projectDir: '',
            hasTestScript: true,
            ...over,
          } as DependencyFacts,
        ],
      ]);
    const failed = (landed?: DependencyPlan): ChainOutcome => ({
      ok: false,
      step: step('main', transitive),
      code: 'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE',
      detail: 'x',
      ...(landed ? { landed } : {}),
    });
    const built = (name: string): ChainOutcome =>
      ({ ok: true, step: step(name), remediation: {} }) as unknown as ChainOutcome;
    const minor = planOf('main', { ...transitive, to: '1.1.0', jump: 'minor' });
    const patch = planOf('main', { ...transitive, to: '1.0.3' });
    const names = (steps: ChainStep[]) => steps.map((s) => `${s.plan.packageName}@${s.plan.to}`);

    it('and the whole chain is built again in order', () => {
      const outcomes = [built('a'), failed(minor), built('z')];
      const out = judgeLanded(outcomes, facts(), DEFAULT_CONFIG);
      expect(names(out.rebuild)).toEqual(['a@1.0.1', 'z@1.0.1', 'main@1.1.0']);
      expect(out.rebuild[2]?.findingIds).toEqual(['main']);
      expect(out.kept).toEqual([outcomes[0], outcomes[2]]);
      const same = judgeLanded([built('z'), failed(patch)], facts(), DEFAULT_CONFIG);
      expect(names(same.rebuild)).toEqual(['main@1.0.3', 'z@1.0.1']);
    });

    it('which explains a minor step it does not allow', () => {
      const code = (f: ReadonlyMap<string, DependencyFacts>, config = DEFAULT_CONFIG) => {
        const out = judgeLanded([built('a'), failed(minor)], f, config);
        expect(out.rebuild).toEqual([]);
        const o = out.kept[1];
        return o?.ok === false ? o.code : undefined;
      };
      expect(code(facts({ hasTestScript: false }))).toBe('ABSTAIN_MINOR_REQUIRES_TESTS');
      expect(code(facts({ projectDir: 'app' }))).toBe('ABSTAIN_MINOR_REQUIRES_TESTS');
      const dependencies = { ...DEFAULT_CONFIG.dependencies, allowMinor: false };
      expect(code(facts(), { ...DEFAULT_CONFIG, dependencies })).toBe('ABSTAIN_MINOR_DISABLED');
      // A patch step needs no tests.
      const out = judgeLanded([failed(patch)], facts({ projectDir: 'app' }), DEFAULT_CONFIG);
      expect(names(out.rebuild)).toEqual(['main@1.0.3']);
    });

    it('and nothing is built again without one', () => {
      const outcomes = [built('a'), failed()];
      expect(judgeLanded(outcomes, facts(), DEFAULT_CONFIG)).toEqual({
        kept: outcomes,
        rebuild: [],
      });
    });
  });
});

it('limits the size of all the patches together, not of each one', async () => {
  const filler = (name: string, count: number) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`${name}/node_modules/filler-${i}`, '1.0.0']),
    );
  const w = world({
    lock: { a: '1.0.0', b: '1.0.0', c: '1.0.0' },
    update: (name) => ({ [name]: '1.0.1', ...filler(name, name === 'c' ? 10 : 5000) }),
  });
  const out = await w.build([step('a'), step('b'), step('c')]);
  expect(out.map((o) => (o.ok ? 'ok' : o.code))).toEqual(['ok', 'ABSTAIN_PATCH_TOO_LARGE', 'ok']);
}, 20_000);

it('leaves no scratch worktree behind', async () => {
  const w = world({ lock: { main: '1.0.0' }, update: () => ({ main: '1.0.1' }), advisories: own });
  await w.settle([step('main')]);
  expect(existsSync(join(dirname(w.repo.dir), 'chain'))).toBe(false);
});
