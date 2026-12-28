import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import type { OsvScannerAnalyzer } from '../../src/analyzers/index.ts';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import type { DependencyPlan, Finding } from '../../src/domain/index.ts';
import { ProcessToolRunner, Workspace } from '../../src/execution/index.ts';
import type { ToolCommand, ToolResult, ToolRunner } from '../../src/execution/index.ts';
import { settleChain } from '../../src/pipeline/verify-static.ts';
import { DependencyRemediator } from '../../src/remediation/index.ts';
import type { ChainStep, PinnedPackage } from '../../src/remediation/index.ts';
import { createLogger, sha256Hex, stableStringify } from '../../src/shared/index.ts';
import { analysis } from './records.ts';
import { buildRepo, lockWith } from './repo-builder.ts';

/** A registry, an npm and an OSV made up for a test, around a real Git repository. */

export const day = (n: number): string => new Date(Date.UTC(2026, 0, n)).toISOString();

/** What the registry and OSV know: version → day of publication and flags. */
export type Releases = Record<string, { day: number; vulnerable?: true; deprecated?: true }>;

export const planOf = (
  packageName: string,
  over: Partial<DependencyPlan> = {},
): DependencyPlan => ({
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
export const step = (packageName: string, over: Partial<DependencyPlan> = {}): ChainStep => ({
  plan: planOf(packageName, over),
  findingIds: [packageName],
});

export interface World {
  /** Installed versions, by path under `node_modules/`. */
  readonly lock: Record<string, string>;
  /** What each path of `lock` depends on. */
  readonly uses?: Record<string, string[]>;
  /** Specifiers in `package.json`; without it, every package is a direct dependency. */
  readonly direct?: Record<string, string>;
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

const anyOf = (names: string[]) => Object.fromEntries(names.map((n) => [n, '*']));

export function world(w: World) {
  const names = [...new Set(Object.keys(w.lock).map((p) => p.split('node_modules/').pop() ?? ''))];
  const files = lockWith(w.direct ?? Object.fromEntries(names.map((n) => [n, '1.0.0'])));
  const doc = JSON.parse(files['package-lock.json']);
  doc.packages = {
    '': doc.packages[''],
    ...Object.fromEntries(
      Object.entries(w.lock).map(([path, version]) => [
        `node_modules/${path}`,
        { version, ...(w.uses?.[path] ? { dependencies: anyOf(w.uses[path]) } : {}) },
      ]),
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
        const at = `node_modules/${path}`;
        lock.packages[at] = { ...lock.packages[at], version };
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
  /** Looks for updates of direct dependencies on top of the chain of `steps`. */
  const parents = async (
    pinned: PinnedPackage[],
    over: { steps?: ChainStep[]; allows?: (p: DependencyPlan) => boolean; now?: () => number } = {},
  ) => {
    const built = over.steps ? await build(over.steps) : [];
    updates.length = 0;
    return remediator.parentUpdates(
      head,
      join(root, 'parents'),
      repo.headSha,
      built.flatMap((o) => (o.ok ? [o.remediation] : [])),
      pinned,
      over.allows ?? (() => true),
      over.now ?? (() => 0),
    );
  };
  return { repo, updates, warnings, settled, settle, credited, build, parents };
}

/** The advisory every package has in its first version. */
export const own = (name: string, version: string): string[] =>
  version === '1.0.0' ? [`GHSA-${name}`] : [];
