import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OsvScannerAnalyzer } from '../../src/analyzers/index.ts';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import type { DependencyPlan, Finding } from '../../src/domain/index.ts';
import { ProcessToolRunner, Workspace } from '../../src/execution/index.ts';
import type { ToolCommand, ToolResult, ToolRunner } from '../../src/execution/index.ts';
import { newestReleaseMs } from '../../src/pipeline/dependencies.ts';
import { DependencyRemediator, SIBLING_MARGIN_MS } from '../../src/remediation/index.ts';
import type { ChainStep } from '../../src/remediation/index.ts';
import { verifyStaticRound } from '../../src/verification/index.ts';
import { buildRepo, lockWith } from '../helpers/repo-builder.ts';

const PUBLISHED = '2026-01-10T00:00:00.000Z';
const at = (ms: number): string => new Date(Date.parse(PUBLISHED) + ms).toISOString();

const step = (packageName: string, over: Partial<DependencyPlan> = {}): ChainStep => ({
  plan: {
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
    publishedAt: PUBLISHED,
    ...over,
  },
  findingIds: [packageName],
});

const anyTime = (): number => Number.MAX_SAFE_INTEGER;

type Reply = { set?: Record<string, string>; error?: string };

/** Real git, and an npm whose updates write the versions `reply` says. */
function fakeNpm(reply: (name: string, before: string) => Reply) {
  const real = new ProcessToolRunner();
  const cutoffs: string[] = [];
  /** The `.npmrc` npm would read, at each update. */
  const npmrcs: string[] = [];
  const runner: ToolRunner = {
    async run(cmd: ToolCommand): Promise<ToolResult> {
      if (cmd.command !== 'npm') return real.run(cmd);
      const done = { stdout: '{}', stderr: '', timedOut: false, truncated: false, durationMs: 1 };
      if (cmd.args[0] === 'ls') return { ...done, exitCode: 0 };
      const name = (cmd.args[1] ?? '').split('@')[0] ?? '';
      const before = cmd.args.find((a) => a.startsWith('--before='))?.slice(9) ?? '';
      cutoffs.push(before);
      const npmrc = join(cmd.cwd as string, '.npmrc');
      if (existsSync(npmrc)) npmrcs.push(readFileSync(npmrc, 'utf8'));
      const { set = {}, error } = reply(name, before);
      if (error) return { ...done, exitCode: 1, stderr: `npm error code ${error}\n` };
      const file = join(cmd.cwd as string, 'package-lock.json');
      const lock = JSON.parse(readFileSync(file, 'utf8'));
      for (const [pkg, version] of Object.entries(set)) {
        lock.packages[`node_modules/${pkg}`].version = version;
      }
      writeFileSync(file, JSON.stringify(lock, null, 2));
      return { ...done, exitCode: 0 };
    },
  };
  return { runner, cutoffs, npmrcs };
}

function project(packages: Record<string, string>, files: Record<string, string> = {}) {
  const repo = buildRepo('dep-vulnerable', { headFiles: { ...lockWith(packages), ...files } });
  return { repo, scratch: (name: string) => join(dirname(repo.dir), name) };
}

describe('the facts about a finding', () => {
  it('take min-release-age from the .npmrc next to the manifest (ADR-047)', async () => {
    const checkoutDir = mkdtempSync(join(tmpdir(), 're-facts-'));
    mkdirSync(join(checkoutDir, 'app'));
    writeFileSync(join(checkoutDir, '.npmrc'), 'min-release-age=30\n');
    writeFileSync(join(checkoutDir, 'app', 'package.json'), '{}');
    const remediator = new DependencyRemediator({
      // The registry does not answer: only what the project says is under test.
      runner: { run: () => Promise.reject(new Error('offline')) },
      neutralDir: tmpdir(),
      newestReleaseMs: anyTime,
    });
    const assess = () =>
      remediator.assess(
        {
          category: 'security.dependency.vulnerable',
          location: {
            lockfilePath: 'app/package-lock.json',
            packageName: 'parent',
            version: '1.0.0',
            direct: true,
          },
          evidence: { redacted: false },
        } as unknown as Finding,
        { checkoutDir, lockfileVersion: 3 },
      );
    expect(await assess()).not.toHaveProperty('projectMinReleaseAgeDays');
    writeFileSync(join(checkoutDir, 'app', '.npmrc'), 'min-release-age=7\n');
    expect(await assess()).toMatchObject({ projectMinReleaseAgeDays: 7, lookupError: 'offline' });
  });
});

describe('packages published together', () => {
  const build = async (
    reply: (name: string, before: string) => Reply,
    over: {
      newestReleaseMs?: (projectDays?: number) => number;
      plan?: Partial<DependencyPlan>;
      npmrc?: string;
    } = {},
  ) => {
    const { repo, scratch } = project(
      { parent: '1.0.0' },
      over.npmrc === undefined ? {} : { '.npmrc': over.npmrc },
    );
    const { runner, cutoffs, npmrcs } = fakeNpm(reply);
    const remediator = new DependencyRemediator({
      runner,
      neutralDir: tmpdir(),
      newestReleaseMs: over.newestReleaseMs ?? anyTime,
    });
    const head = new Workspace(repo.dir, runner);
    const [outcome] = await remediator.buildChain(head, scratch('chain'), repo.headSha, [
      step('parent', over.plan),
    ]);
    return { outcome, cutoffs, npmrcs };
  };
  /** The release needs a package that reached the registry two minutes later. */
  const lateSibling =
    (code: string) =>
    (_: string, before: string): Reply =>
      Date.parse(before) < Date.parse(at(120_000)) ? { error: code } : { set: { parent: '1.0.1' } };

  it.each(['ETARGET', 'ENOVERSIONS'])('waits for a sibling when npm says %s', async (code) => {
    const { outcome, cutoffs } = await build(lateSibling(code));
    expect(outcome).toMatchObject({ ok: true });
    expect(cutoffs).toEqual([PUBLISHED, at(SIBLING_MARGIN_MS)]);
  });

  it('keeps the exact time when it is enough', async () => {
    const { outcome, cutoffs } = await build(() => ({ set: { parent: '1.0.1' } }));
    expect(outcome).toMatchObject({ ok: true });
    expect(cutoffs).toEqual([PUBLISHED]);
  });

  it('never reaches past the minimum release age', async () => {
    const limit = Date.parse(PUBLISHED) + 60_000;
    const short = await build(lateSibling('ETARGET'), { newestReleaseMs: () => limit });
    expect(short.outcome).toMatchObject({ ok: false, code: 'ABSTAIN_UPDATE_FAILED' });
    expect(short.cutoffs).toEqual([PUBLISHED, at(60_000)]);
    const none = await build(lateSibling('ETARGET'), {
      newestReleaseMs: () => Date.parse(PUBLISHED),
    });
    expect(none.cutoffs).toEqual([PUBLISHED]);
  });

  it('takes the stricter of the configuration and the project (ADR-047)', async () => {
    // Ten days after the release, plus half the margin for its siblings.
    const now = new Date(Date.parse(at(10 * 86_400_000 + SIBLING_MARGIN_MS / 2)));
    const newest = newestReleaseMs(DEFAULT_CONFIG, now);
    expect([undefined, 0, 2, 3].map((d) => newest(d))).toEqual(Array(4).fill(newest(3)));
    expect(newest(10)).toBe(Date.parse(at(SIBLING_MARGIN_MS / 2)));

    const cutoffsWith = async (npmrc: string) => {
      const out = await build(lateSibling('ETARGET'), { newestReleaseMs: newest, npmrc });
      // npm resolves with the date the engine gives it, never with the project's setting.
      expect(out.npmrcs.join('')).toBe('');
      return out.cutoffs;
    };
    expect(await cutoffsWith('min-release-age=10\n')).toEqual([
      PUBLISHED,
      at(SIBLING_MARGIN_MS / 2),
    ]);
    expect(await cutoffsWith('min-release-age=11\n')).toEqual([PUBLISHED]);
    expect(await cutoffsWith('min-release-age=0\n')).toEqual([PUBLISHED, at(SIBLING_MARGIN_MS)]);
  });

  it('does not repeat other failures, and does not blame the versions for them', async () => {
    const { outcome, cutoffs } = await build(() => ({ error: 'ERESOLVE' }));
    expect(outcome).toMatchObject({ ok: false, code: 'ABSTAIN_UPDATE_FAILED' });
    expect(cutoffs).toHaveLength(1);
  });

  it('still refuses a later release than the one chosen', async () => {
    const { outcome } = await build(
      (_, before) => (before === PUBLISHED ? { error: 'ETARGET' } : { set: { parent: '1.0.2' } }),
      { plan: { direct: false, style: 'in-range' } },
    );
    expect(outcome).toMatchObject({ ok: false, code: 'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE' });
  });
});

describe('findings that go away with the update of another package', () => {
  const PACKAGES = { parent: '1.0.0', child: '1.0.0', other: '1.0.0', stays: '1.0.0' };
  const vulnerable = (name: string, version: string): Finding => ({
    id: name,
    category: 'security.dependency.vulnerable',
    severity: 'medium',
    source: { analyzerId: 'osv-scanner', ruleId: `GHSA-${name}`, toolVersion: '0' },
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
      advisories: [{ id: `GHSA-${name}`, aliases: [], fixedVersions: ['1.0.1'] }],
      redacted: false,
    },
    remediable: null,
    deltaStatus: 'new',
    revision: { sha: 'a'.repeat(40), role: 'head' },
  });
  /** Every package is vulnerable at 1.0.0 and nowhere else. */
  const osv = {
    analyze: async ({ workspaceDir }: { workspaceDir: string }) => {
      const lock = JSON.parse(readFileSync(join(workspaceDir, 'package-lock.json'), 'utf8'));
      return {
        analyzerId: 'osv-scanner',
        toolVersion: '0',
        status: 'completed',
        durationMs: 1,
        findings: Object.keys(PACKAGES)
          .filter((n) => lock.packages[`node_modules/${n}`]?.version === '1.0.0')
          .map((n) => vulnerable(n, '1.0.0')),
      };
    },
  } as unknown as OsvScannerAnalyzer;

  const verify = async (steps: ChainStep[], breakFirst = false) => {
    const { repo, scratch } = project(PACKAGES);
    const { runner } = fakeNpm((name) => ({
      set: { [name]: '1.0.1', ...(name === 'parent' ? { child: '1.0.1' } : {}) },
    }));
    const head = new Workspace(repo.dir, runner);
    const remediator = new DependencyRemediator({
      runner,
      neutralDir: tmpdir(),
      newestReleaseMs: anyTime,
    });
    const built = await remediator.buildChain(head, scratch('chain'), repo.headSha, steps);
    const remediations = built.flatMap((o) => (o.ok ? [o.remediation] : []));
    expect(remediations).toHaveLength(steps.length);
    return verifyStaticRound({
      head,
      headSha: repo.headSha,
      scratchDir: scratch('verify'),
      config: DEFAULT_CONFIG,
      runner,
      osv,
      findings: Object.keys(PACKAGES).map((n) => vulnerable(n, '1.0.0')),
      remediations: breakFirst
        ? remediations.map((r, i) => (i === 0 ? { ...r, findingIds: ['stays'] } : r))
        : remediations,
    });
  };

  it('are credited to that update, and only to it', async () => {
    const out = await verify([step('other'), step('parent')]);
    expect(out.failed).toBe(false);
    expect(out.remediations.map((r) => [r.status, r.findingIds])).toEqual([
      ['verified', ['other']],
      ['verified', ['child', 'parent']],
    ]);
  });

  it('are not credited while the chain still has a patch that fails', async () => {
    const out = await verify([step('other'), step('parent')], true);
    expect(out.failed).toBe(true);
    expect(out.remediations.map((r) => [r.status, r.findingIds])).toEqual([
      ['discarded', ['stays']],
      ['verified', ['parent']],
    ]);
  });
});
