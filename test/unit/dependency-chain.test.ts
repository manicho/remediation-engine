import { readFileSync, writeFileSync } from 'node:fs';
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

type Reply = { set?: Record<string, string>; error?: string };

/** Real git, and an npm whose updates write the versions `reply` says. */
function fakeNpm(reply: (name: string, before: string) => Reply) {
  const real = new ProcessToolRunner();
  const cutoffs: string[] = [];
  const runner: ToolRunner = {
    async run(cmd: ToolCommand): Promise<ToolResult> {
      if (cmd.command !== 'npm') return real.run(cmd);
      const done = { stdout: '{}', stderr: '', timedOut: false, truncated: false, durationMs: 1 };
      if (cmd.args[0] === 'ls') return { ...done, exitCode: 0 };
      const name = (cmd.args[1] ?? '').split('@')[0] ?? '';
      const before = cmd.args.find((a) => a.startsWith('--before='))?.slice(9) ?? '';
      cutoffs.push(before);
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
  return { runner, cutoffs };
}

function project(packages: Record<string, string>) {
  const repo = buildRepo('dep-vulnerable', { headFiles: lockWith(packages) });
  return { repo, scratch: (name: string) => join(dirname(repo.dir), name) };
}

describe('packages published together', () => {
  const build = async (
    reply: (name: string, before: string) => Reply,
    over: { newestReleaseMs?: number; plan?: Partial<DependencyPlan> } = {},
  ) => {
    const { repo, scratch } = project({ parent: '1.0.0' });
    const { runner, cutoffs } = fakeNpm(reply);
    const remediator = new DependencyRemediator({
      runner,
      neutralDir: tmpdir(),
      newestReleaseMs: over.newestReleaseMs ?? Number.MAX_SAFE_INTEGER,
    });
    const head = new Workspace(repo.dir, runner);
    const [outcome] = await remediator.buildChain(head, scratch('chain'), repo.headSha, [
      step('parent', over.plan),
    ]);
    return { outcome, cutoffs };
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
    const short = await build(lateSibling('ETARGET'), { newestReleaseMs: limit });
    expect(short.outcome).toMatchObject({ ok: false, code: 'ABSTAIN_UPDATE_FAILED' });
    expect(short.cutoffs).toEqual([PUBLISHED, at(60_000)]);
    const none = await build(lateSibling('ETARGET'), { newestReleaseMs: Date.parse(PUBLISHED) });
    expect(none.cutoffs).toEqual([PUBLISHED]);
    expect(newestReleaseMs(DEFAULT_CONFIG, new Date(Date.parse(PUBLISHED) + 3 * 86_400_000))).toBe(
      Date.parse(PUBLISHED),
    );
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
      newestReleaseMs: Number.MAX_SAFE_INTEGER,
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
