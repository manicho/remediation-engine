import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import type { Decision, DependencyFacts, DependencyPlan } from '../../src/domain/index.ts';
import {
  applyChainOutcomes,
  chainWith,
  pinnedPackages,
  withParentUpdates,
} from '../../src/pipeline/dependencies.ts';
import { allowsParentUpdate } from '../../src/policy/index.ts';
import { directDependents } from '../../src/remediation/index.ts';
import type { ChainOutcome, ChainStep, PinnedPackage } from '../../src/remediation/index.ts';
import { planOf, step, world } from '../helpers/npm-world.ts';
import type { World } from '../helpers/npm-world.ts';

/** Updating a direct dependency to get rid of a vulnerable one it brings along (ADR-049). */

const pin = (packageName: string, over: Partial<PinnedPackage> = {}): PinnedPackage => ({
  packageName,
  lockfilePath: 'package-lock.json',
  projectDir: '',
  versions: ['1.0.0'],
  advisories: [`GHSA-${packageName}`],
  findingIds: [packageName],
  ...over,
});

describe('the direct dependencies that bring a package along', () => {
  const lock = (packages: Record<string, object>) => JSON.stringify({ packages });
  const names = (text: string, name = 'bad', versions = ['1.0.0']) =>
    directDependents(text, name, new Set(versions)).map((d) => d.packageName);

  it('are found through the whole graph, closest first', () => {
    const text = lock({
      '': { dependencies: { far: '^1.0.0', unrelated: '1' }, devDependencies: { near: '~2.0.0' } },
      'node_modules/far': { version: '1.0.0', dependencies: { middle: '1' } },
      'node_modules/middle': { version: '1.0.0', optionalDependencies: { bad: '1' } },
      'node_modules/near': { version: '2.0.0', dependencies: { bad: '1' } },
      'node_modules/unrelated': { version: '1.0.0', dependencies: { good: '1' } },
      'node_modules/good': { version: '1.0.0' },
      'node_modules/bad': { version: '1.0.0', dependencies: { middle: '1' } },
    });
    expect(directDependents(text, 'bad', new Set(['1.0.0']))).toEqual([
      { packageName: 'near', from: '2.0.0', group: 'devDependencies', spec: '~2.0.0' },
      { packageName: 'far', from: '1.0.0', group: 'dependencies', spec: '^1.0.0' },
    ]);
  });

  it('are the ones that resolve to the vulnerable copy, as Node.js does', () => {
    const text = lock({
      '': { dependencies: { a: '1', b: '1', '@s/c': '1' } },
      'node_modules/a': { version: '1.0.0', dependencies: { bad: '1' } },
      'node_modules/a/node_modules/bad': { version: '2.0.0' },
      'node_modules/b': { version: '1.0.0', dependencies: { bad: '1' } },
      'node_modules/@s/c': { version: '1.0.0', dependencies: { d: '1' } },
      'node_modules/@s/c/node_modules/d': { version: '1.0.0', dependencies: { bad: '1' } },
      'node_modules/@s/c/node_modules/bad': { version: '3.0.0' },
      'node_modules/bad': { version: '1.0.0' },
    });
    expect(names(text)).toEqual(['b']);
    expect(names(text, 'bad', ['2.0.0'])).toEqual(['a']);
    expect(names(text, 'bad', ['3.0.0'])).toEqual(['@s/c']);
    expect(names(text, 'bad', ['1.0.0', '3.0.0']).sort()).toEqual(['@s/c', 'b']);
    expect(names(text, 'bad', ['9.0.0'])).toEqual([]);
  });

  it('leave out peers, the package itself and copies nested in another package', () => {
    const text = lock({
      '': { dependencies: { plugin: '1', bad: '1', host: '1' } },
      'node_modules/bad': { version: '1.0.0' },
      'node_modules/plugin': { version: '1.0.0', peerDependencies: { bad: '1' } },
      'node_modules/host': { version: '1.0.0', dependencies: { plugin: '2' } },
      'node_modules/host/node_modules/plugin': { version: '2.0.0', dependencies: { bad: '1' } },
    });
    expect(names(text)).toEqual(['host']);
  });
});

describe('the update of a direct dependency', () => {
  const RELEASES = {
    parent: {
      '1.0.1': { day: 1 },
      '1.0.2': { day: 2 },
      '1.0.3': { day: 3, deprecated: true },
      '1.0.4': { day: 900 },
      '1.1.0': { day: 4 },
      '1.2.0': { day: 5 },
      '1.3.0': { day: 6, vulnerable: true },
      '2.0.0': { day: 7 },
    },
    bad: { '1.0.1': { day: 1, vulnerable: true }, '1.1.0': { day: 1 }, '3.0.0': { day: 1 } },
  } as const;
  /** `parent` brings `bad`; `fixes` says which version of it each version of `parent` brings. */
  const pinning = (fixes: Record<string, string>, over: Partial<World> = {}) =>
    world({
      lock: { parent: '1.0.0', bad: '1.0.0', other: '1.0.0' },
      uses: { parent: ['bad'] },
      direct: { parent: '^1.0.0', other: '1.0.0' },
      releases: RELEASES,
      newestDay: 100,
      update: (name, wanted) => ({
        [name]: wanted,
        ...(name === 'parent' && fixes[wanted] ? { bad: fixes[wanted] } : {}),
      }),
      ...over,
    });
  const targets = (steps: ChainStep[]) =>
    steps.map((s) => `${s.plan.packageName}@${(s.plan as DependencyPlan).to}`);

  it('is the newest patch that is old enough, when it is enough', async () => {
    const w = pinning({ '1.0.2': '1.1.0', '1.2.0': '1.1.0' });
    const [found, ...rest] = await w.parents([pin('bad')]);
    expect(rest).toEqual([]);
    expect(found).toEqual({
      findingIds: ['bad'],
      plan: {
        kind: 'dependency',
        packageName: 'parent',
        lockfilePath: 'package-lock.json',
        projectDir: '',
        from: '1.0.0',
        to: '1.0.2',
        jump: 'patch',
        direct: true,
        group: 'dependencies',
        style: 'caret',
        advisories: ['GHSA-bad'],
        updatedFor: 'bad@1.0.0',
        publishedAt: '2026-01-02T00:00:00.000Z',
      },
    });
    expect(w.updates).toEqual(['parent@1.0.2']);
    expect(existsSync(join(dirname(w.repo.dir), 'parents'))).toBe(false);
  });

  it('is the newest minor when the patch is not enough, and never a major', async () => {
    const w = pinning({ '1.2.0': '1.1.0', '2.0.0': '1.1.0' });
    expect(targets(await w.parents([pin('bad')]))).toEqual(['parent@1.2.0']);
    expect(w.updates).toEqual(['parent@1.0.2', 'parent@1.2.0']);
    const major = pinning({ '2.0.0': '1.1.0' });
    expect(await major.parents([pin('bad')])).toEqual([]);
    expect(major.updates).toEqual(['parent@1.0.2', 'parent@1.2.0']);
  });

  it('is only tried when the policy allows it', async () => {
    const w = pinning({ '1.2.0': '1.1.0' });
    expect(await w.parents([pin('bad')], { allows: (p) => p.jump === 'patch' })).toEqual([]);
    expect(w.updates).toEqual(['parent@1.0.2']);
  });

  it('is not enough when it brings another vulnerable or unknown version', async () => {
    expect(await pinning({ '1.0.2': '1.0.1' }).parents([pin('bad')])).toEqual([]);
    expect(await pinning({ '1.0.2': '0.9.0' }).parents([pin('bad')])).toEqual([]);
    const w = pinning({ '1.0.2': '1.0.1', '1.2.0': '3.0.0' });
    expect(targets(await w.parents([pin('bad')]))).toEqual(['parent@1.2.0']);
  });

  it('is not enough while a vulnerable copy stays', async () => {
    const w = pinning(
      { '1.0.2': '1.1.0' },
      { lock: { parent: '1.0.0', bad: '1.0.0', 'other/node_modules/bad': '1.0.0' } },
    );
    expect(await w.parents([pin('bad')])).toEqual([]);
  });

  it('goes on with the next direct dependency when npm fails', async () => {
    const w = world({
      lock: { near: '1.0.0', far: '1.0.0', bad: '1.0.0' },
      uses: { near: ['bad'], far: ['near'] },
      direct: { near: '1.0.0', far: '1.0.0' },
      releases: { near: { '1.0.1': { day: 1 } }, far: { '1.0.1': { day: 1 } }, bad: RELEASES.bad },
      update: (name) => (name === 'near' ? 'ERESOLVE' : { far: '1.0.1', bad: '1.1.0' }),
    });
    expect(targets(await w.parents([pin('bad')]))).toEqual(['far@1.0.1']);
    expect(w.updates).toEqual(['near@1.0.1', 'far@1.0.1']);
  });

  it('is judged by itself, not with what another one achieved', async () => {
    const w = world({
      lock: {
        a: '1.0.0',
        b: '1.0.0',
        'a/node_modules/bad': '1.0.0',
        'b/node_modules/bad': '1.0.0',
      },
      uses: { a: ['bad'], b: ['bad'] },
      direct: { a: '1.0.0', b: '1.0.0' },
      releases: { a: { '1.0.1': { day: 1 } }, b: { '1.0.1': { day: 1 } }, bad: RELEASES.bad },
      update: (name) => ({ [name]: '1.0.1', [`${name}/node_modules/bad`]: '1.1.0' }),
    });
    expect(await w.parents([pin('bad')])).toEqual([]);
    expect(w.updates).toEqual(['a@1.0.1', 'b@1.0.1']);
  });

  it('fits, together with the other patches, in the limit of size', async () => {
    const filler = (name: string) =>
      Object.fromEntries(
        Array.from({ length: 5000 }, (_, i) => [`${name}/node_modules/filler-${i}`, '1.0.0']),
      );
    const w = world({
      lock: { a: '1.0.0', b: '1.0.0', other: '1.0.0', bad: '1.0.0', worse: '1.0.0' },
      uses: { a: ['bad'], b: ['worse'] },
      direct: { a: '1.0.0', b: '1.0.0', other: '1.0.0' },
      releases: {
        a: { '1.0.1': { day: 1 } },
        b: { '1.0.1': { day: 1 }, '1.1.0': { day: 1 } },
        bad: RELEASES.bad,
        worse: RELEASES.bad,
      },
      update: (name, wanted) => ({
        [name]: wanted,
        ...(name === 'a' ? { bad: '1.1.0' } : name === 'b' ? { worse: '1.1.0' } : {}),
        ...(wanted === '1.1.0' ? {} : filler(name)),
      }),
    });
    const pins = [pin('bad'), pin('worse')];
    // The patch step of `b` is too large next to the update of `a`; its minor step is not.
    expect(targets(await w.parents(pins))).toEqual(['a@1.0.1', 'b@1.1.0']);
    // And the update of `a` is too large next to a patch of the same size.
    expect(targets(await w.parents(pins, { steps: [step('other')] }))).toEqual(['b@1.1.0']);
  }, 20_000);

  it('is not tried on a specifier that is not a plain range, nor without the registry', async () => {
    const git = pinning({ '1.0.2': '1.1.0' }, { direct: { parent: 'github:a/b' } });
    expect(await git.parents([pin('bad')])).toEqual([]);
    const offline = pinning({ '1.0.2': '1.1.0' }, { releases: {} });
    expect(await offline.parents([pin('bad')])).toEqual([]);
    expect([...git.updates, ...offline.updates]).toEqual([]);
  });

  it('does not touch a dependency the chain already updates', async () => {
    const w = pinning({ '1.0.2': '1.1.0' });
    expect(await w.parents([pin('bad')], { steps: [step('parent')] })).toEqual([]);
    expect(w.updates).toEqual([]);
    expect(targets(await w.parents([pin('bad')], { steps: [step('other')] }))).toEqual([
      'parent@1.0.2',
    ]);
  });

  it('is made once for all the packages it gets rid of', async () => {
    const w = pinning(
      {},
      {
        lock: { parent: '1.0.0', bad: '1.0.0', worse: '1.0.0' },
        uses: { parent: ['bad', 'worse'] },
        update: () => ({ parent: '1.0.2', bad: '1.1.0', worse: '1.1.0' }),
      },
    );
    expect(await w.parents([pin('bad'), pin('worse')])).toHaveLength(1);
    expect(w.updates).toEqual(['parent@1.0.2']);
  });

  it('is looked for within limits of time and number', async () => {
    let clock = 0;
    const slow = pinning({ '1.2.0': '1.1.0' });
    expect(await slow.parents([pin('bad')], { now: () => (clock += 100_000) })).toEqual([]);
    expect(slow.updates).toEqual(['parent@1.0.2']);

    const users = ['a', 'b', 'c', 'd', 'e'];
    const all = Object.fromEntries(users.map((n) => [n, '1.0.0']));
    const wide = world({
      lock: { ...all, bad: '1.0.0' },
      uses: Object.fromEntries(users.map((n) => [n, ['bad']])),
      direct: all,
      releases: Object.fromEntries(users.map((n) => [n, { '1.0.1': { day: 1 } }])),
      update: (name) => ({ [name]: '1.0.1' }),
    });
    await wide.parents([pin('bad')]);
    expect(wide.updates).toHaveLength(4);

    const bads = ['1', '2', '3', '4', '5', '6'];
    const many = world({
      lock: Object.fromEntries(
        bads.flatMap((n) => [
          [`p${n}`, '1.0.0'],
          [`bad${n}`, '1.0.0'],
        ]),
      ),
      uses: Object.fromEntries(bads.map((n) => [`p${n}`, [`bad${n}`]])),
      direct: Object.fromEntries(bads.map((n) => [`p${n}`, '1.0.0'])),
      releases: Object.fromEntries(
        bads.flatMap((n) => [
          [`p${n}`, { '1.0.1': { day: 1 } }],
          [`bad${n}`, { '1.0.1': { day: 1 } }],
        ]),
      ),
      update: (name) => ({ [name]: '1.0.1', [name.replace('p', 'bad')]: '1.0.1' }),
    });
    expect(await many.parents(bads.map((n) => pin(`bad${n}`)))).toHaveLength(5);
  }, 20_000);

  it('says in its commit what it is for', async () => {
    const w = pinning({ '1.0.2': '1.1.0' });
    const [out] = await w.build(await w.parents([pin('bad')]));
    expect(out?.ok === true && out.remediation.commitMessage).toContain(
      'because it brings the vulnerable bad@1.0.0 along',
    );
  });
});

describe('which packages need it', () => {
  const facts = (over: Partial<DependencyFacts> = {}) =>
    ({
      packageName: 'bad',
      from: '1.0.0',
      lockfilePath: 'package-lock.json',
      projectDir: '',
      direct: false,
      advisoryIds: ['GHSA-1'],
      hasTestScript: true,
      ...over,
    }) as DependencyFacts;
  const abstained = (findingId: string, code: string) =>
    ({ findingId, action: 'abstain', code, detail: '' }) as Decision;

  it.each([
    ['ABSTAIN_TRANSITIVE_NOT_RESOLVABLE', 1],
    ['ABSTAIN_MINOR_REQUIRES_TESTS', 1],
    ['ABSTAIN_MINOR_DISABLED', 1],
    ['ABSTAIN_MAJOR_UPGRADE', 0],
    ['ABSTAIN_BELOW_SEVERITY_THRESHOLD', 0],
    ['ABSTAIN_RELEASE_TOO_RECENT', 0],
  ])('%s: %i', (code, count) => {
    expect(pinnedPackages([abstained('a', code)], new Map([['a', facts()]]))).toHaveLength(count);
    // The update of a direct dependency is a decision about itself.
    const direct = new Map([['a', facts({ direct: true })]]);
    expect(pinnedPackages([abstained('a', code)], direct)).toEqual([]);
  });

  it('joins the findings of a package in the same lockfile', () => {
    const code = 'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE';
    const all = new Map([
      ['b', facts({ from: '1.10.0', advisoryIds: ['GHSA-2', 'GHSA-1'] })],
      ['a', facts({ from: '1.9.0' })],
      ['c', facts({ lockfilePath: 'app/package-lock.json', projectDir: 'app' })],
    ]);
    const fixed = { findingId: 'd', action: 'remediate' } as Decision;
    expect(pinnedPackages([...['b', 'a', 'c'].map((i) => abstained(i, code)), fixed], all)).toEqual(
      [
        pin('bad', {
          versions: ['1.9.0', '1.10.0'],
          advisories: ['GHSA-1', 'GHSA-2'],
          findingIds: ['a', 'b'],
        }),
        pin('bad', {
          lockfilePath: 'app/package-lock.json',
          projectDir: 'app',
          advisories: ['GHSA-1'],
          findingIds: ['c'],
        }),
      ],
    );
  });

  it('follows the policy of any other update', () => {
    const minor = planOf('parent', { to: '1.1.0', jump: 'minor' });
    const patch = planOf('parent');
    const with_ = (over: object) => ({
      ...DEFAULT_CONFIG,
      dependencies: { ...DEFAULT_CONFIG.dependencies, ...over },
    });
    expect(allowsParentUpdate(facts(), DEFAULT_CONFIG, minor)).toBe(true);
    expect(allowsParentUpdate(facts(), with_({ allowMinor: false }), minor)).toBe(false);
    for (const projectDir of ['', 'app']) {
      const untested = facts({ projectDir, hasTestScript: false });
      expect(allowsParentUpdate(facts({ projectDir }), DEFAULT_CONFIG, minor)).toBe(true);
      expect(allowsParentUpdate(untested, DEFAULT_CONFIG, minor)).toBe(false);
      expect(allowsParentUpdate(untested, DEFAULT_CONFIG, patch)).toBe(true);
    }
    const dev = { ...patch, group: 'devDependencies' } as const;
    expect(allowsParentUpdate(facts(), with_({ includeDevDependencies: true }), dev)).toBe(true);
    expect(allowsParentUpdate(facts(), with_({ includeDevDependencies: false }), dev)).toBe(false);
    expect(allowsParentUpdate(facts(), with_({ includeDevDependencies: false }), patch)).toBe(true);
  });

  const ok = (s: ChainStep): ChainOutcome =>
    ({ ok: true, step: s, remediation: { plan: s.plan } }) as unknown as ChainOutcome;
  const failed = (s: ChainStep): ChainOutcome => ({
    ok: false,
    step: s,
    code: 'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE',
    detail: s.plan.updatedFor ? 'the update' : 'the package',
  });
  const update: ChainStep = { ...step('aaa', { updatedFor: 'bad@1.0.0' }), findingIds: ['bad'] };

  it('puts these updates at the end of the chain', () => {
    const minor = step('m', { jump: 'minor' });
    const chain = chainWith([ok(minor), failed(step('bad')), ok(step('z'))], [update]);
    expect(chain.map((s) => s.plan.packageName)).toEqual(['z', 'm', 'aaa']);
  });

  it('replaces the abstention only when the update could be built', () => {
    const before = [ok(step('z')), failed(step('bad')), failed(step('lost'))];
    const decisions = [abstained('bad', 'ABSTAIN_MINOR_REQUIRES_TESTS')];
    const built = withParentUpdates(before, [ok(step('z')), ok(update)]);
    expect(built).toEqual([ok(step('z')), ok(update), before[2]]);
    expect(applyChainOutcomes(decisions, built).decisions).toEqual([
      {
        findingId: 'bad',
        action: 'remediate',
        remediatorId: 'npm-dependency',
        plan: update.plan,
      },
    ]);
    const not = withParentUpdates(before, [ok(step('z')), failed(update)]);
    expect(not).toEqual(before);
    expect(applyChainOutcomes(decisions, not).decisions[0]).toMatchObject({
      detail: 'the package',
    });
  });
});
