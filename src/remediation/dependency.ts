import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import {
  classifyJump,
  compareVersions,
  isCleanRelease,
  isDependencyLocation,
  isRealTestScript,
  specStyle,
} from '../domain/index.ts';
import type {
  AbstentionCode,
  CandidateVersion,
  DependencyFacts,
  DependencyGroup,
  DependencyPlan,
  Finding,
  Patch,
  DependencyRemediation,
} from '../domain/index.ts';
import type { ToolResult, ToolRunner } from '../execution/index.ts';
import { Workspace, projectMinReleaseAgeDays, runNpm } from '../execution/index.ts';
import { sha256Hex, toErrorMessage } from '../shared/index.ts';
import { directDependents } from './dependents.ts';
import { DEFAULT_REGISTRY, VersionCatalog, npmFlags } from './registry.ts';

const NPM_TIMEOUT_MS = 180_000;
/** Combined size cap of the dependency patches of one run (docs §25.4, artifacts ≤ 2 MB). */
export const MAX_PATCH_BYTES = 600 * 1024;
/**
 * Room for the packages a release needs that are published right after it. The packages of one
 * repository often depend on the exact version of each other and reach the registry minutes apart.
 */
export const SIBLING_MARGIN_MS = 60 * 60 * 1000;
/** Direct dependencies tried for each vulnerable package, and updates of this kind in all. */
const MAX_PARENTS_TRIED = 4;
const MAX_PARENT_UPDATES = 5;
/** No other update is tried after this long: `analyze` has 15 minutes for everything. */
const PARENT_WINDOW_MS = 3 * 60_000;
const GROUPS: readonly DependencyGroup[] = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
];

export interface DependencyRemediatorOptions {
  readonly runner: ToolRunner;
  /** Directory without a project `.npmrc`, used for registry queries. */
  readonly neutralDir: string;
  readonly registry?: string;
  readonly fetchImpl?: typeof fetch;
  /**
   * Nothing published after this moment is ever installed. Takes the `min-release-age` of the
   * project, which can only make it earlier (ADR-047).
   */
  readonly newestReleaseMs: (projectDays?: number) => number;
}

export interface AssessInput {
  /** Absolute path of the checkout the lockfile belongs to. */
  readonly checkoutDir: string;
  readonly lockfileVersion: number;
}

interface PackageManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  workspaces?: unknown;
  scripts?: { test?: unknown };
}

/** One dependency to bump: the plan plus every finding it resolves. */
export interface ChainStep {
  readonly plan: DependencyPlan;
  readonly findingIds: readonly string[];
}

/** A vulnerable package that is not a direct dependency and cannot be updated by itself. */
export interface PinnedPackage {
  readonly packageName: string;
  readonly lockfilePath: string;
  readonly projectDir: string;
  /** Its vulnerable versions, ascending. */
  readonly versions: readonly string[];
  readonly advisories: readonly string[];
  readonly findingIds: readonly string[];
}

export type ChainOutcome =
  | { readonly ok: true; readonly step: ChainStep; readonly remediation: DependencyRemediation }
  | {
      readonly ok: false;
      readonly step: ChainStep;
      readonly code: AbstentionCode;
      readonly detail: string;
      /** Where npm went instead of `step.plan.to`, when that release is clean too (ADR-048). */
      readonly landed?: DependencyPlan;
    };

const shortAdvisories = (ids: readonly string[]): string =>
  ids.length <= 3 ? ids.join(', ') : `${ids.slice(0, 3).join(', ')} +${ids.length - 3} more`;

export function remediationId(plan: DependencyPlan): string {
  return `dep-${sha256Hex(['dep', plan.lockfilePath, plan.packageName, plan.from, plan.to].join('|')).slice(0, 16)}`;
}

/** Conventional Commit message of a dependency bump, without trailers (docs §20.1). */
export function commitMessage(plan: DependencyPlan): string {
  const where = plan.projectDir === '' ? '' : ` in ${plan.projectDir}`;
  const kind = plan.direct ? 'direct' : 'transitive';
  return [
    `fix(deps): bump ${plan.packageName} ${plan.from} -> ${plan.to}${where} (${shortAdvisories(plan.advisories) || 'known vulnerabilities'})`,
    '',
    `Updates the ${kind} dependency ${plan.packageName} from ${plan.from} to ${plan.to} (${plan.jump} update)`,
    ...(plan.updatedFor ? [`because it brings the vulnerable ${plan.updatedFor} along,`] : []),
    `to fix ${plan.advisories.join(', ') || 'known vulnerabilities'}. Only ${plan.direct && plan.style !== 'in-range' ? 'package.json and package-lock.json change' : 'package-lock.json changes'}.`,
  ].join('\n');
}

/** `plan` towards another version of the package; never a major step, which no plan can be. */
function retargeted(plan: DependencyPlan, c: CandidateVersion): DependencyPlan | undefined {
  if (c.publishedAt === undefined) return undefined;
  const jump = classifyJump(plan.from, c.version);
  if (jump === 'major' || jump === 'none') return undefined;
  return { ...plan, to: c.version, jump, publishedAt: c.publishedAt };
}

function countChangedLines(diff: string): number {
  return diff
    .split('\n')
    .filter((l) => (l.startsWith('+') || l.startsWith('-')) && !/^(\+\+\+|---) /.test(l)).length;
}

function changedFiles(diff: string): string[] {
  return [...diff.matchAll(/^diff --git a\/(.+) b\/\1$/gm)].map((m) => m[1] as string);
}

/**
 * Deterministic dependency remediation (docs §26.3 M2, D7): gathers registry facts for the policy
 * and produces patches with the npm CLI (`--package-lock-only --ignore-scripts`, never a script).
 */
export class DependencyRemediator {
  private readonly o: DependencyRemediatorOptions;
  private readonly catalog: VersionCatalog;

  constructor(options: DependencyRemediatorOptions) {
    this.o = options;
    this.catalog = new VersionCatalog({
      runner: options.runner,
      neutralDir: options.neutralDir,
      ...(options.registry ? { registry: options.registry } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  }

  private get registry(): string {
    return this.o.registry ?? DEFAULT_REGISTRY;
  }

  /** Collects what policy P1 needs about a dependency finding. */
  async assess(finding: Finding, input: AssessInput): Promise<DependencyFacts> {
    if (!isDependencyLocation(finding.location)) throw new Error('Not a dependency finding.');
    const loc = finding.location;
    const projectDir =
      posix.dirname(loc.lockfilePath) === '.' ? '' : posix.dirname(loc.lockfilePath);
    const advisories = finding.evidence.advisories ?? [];
    const base = {
      packageName: loc.packageName,
      from: loc.version,
      lockfilePath: loc.lockfilePath,
      projectDir,
      lockfileVersion: input.lockfileVersion,
      direct: loc.direct,
      advisoryIds: advisories.map((a) => a.id),
      advisoriesWithFix: advisories.some((a) => a.fixedVersions.length > 0),
    };
    let manifest: PackageManifest = {};
    try {
      manifest = JSON.parse(
        await readFile(join(input.checkoutDir, projectDir, 'package.json'), 'utf8'),
      ) as PackageManifest;
    } catch {
      // A lockfile without a readable package.json cannot be remediated safely.
      return {
        ...base,
        workspaces: false,
        candidates: [],
        lookupError: 'package.json next to the lockfile is missing or unreadable',
      };
    }
    const workspaces = manifest.workspaces !== undefined && manifest.workspaces !== null;
    const group = loc.direct
      ? GROUPS.find((g) => manifest[g]?.[loc.packageName] !== undefined)
      : undefined;
    const declaredSpec = group ? manifest[group]?.[loc.packageName] : undefined;
    const projectDays = await projectMinReleaseAgeDays(join(input.checkoutDir, projectDir));
    const declared = {
      workspaces,
      ...(projectDays !== undefined ? { projectMinReleaseAgeDays: projectDays } : {}),
      hasTestScript: isRealTestScript(manifest.scripts?.test),
      ...(group ? { group } : {}),
      ...(declaredSpec !== undefined ? { declaredSpec } : {}),
    };
    if (workspaces || input.lockfileVersion < 2) {
      return { ...base, ...declared, candidates: [] };
    }
    try {
      const candidates = await this.catalog.candidates(loc.packageName, loc.version);
      return { ...base, ...declared, candidates };
    } catch (e) {
      return { ...base, ...declared, candidates: [], lookupError: toErrorMessage(e) };
    }
  }

  /**
   * Builds the patches of `steps` one on top of the other in a scratch worktree of `headSha`, so
   * that every diff applies on the state the previous remediation leaves (docs §20.2, ordered
   * commits). A step that npm cannot carry out is reported and leaves no trace.
   */
  async buildChain(
    head: Workspace,
    scratchDir: string,
    headSha: string,
    steps: readonly ChainStep[],
  ): Promise<ChainOutcome[]> {
    const scratch = await head.addWorktree(scratchDir, headSha);
    const outcomes: ChainOutcome[] = [];
    let totalBytes = 0;
    try {
      for (const step of steps) {
        const outcome = await this.applyStep(scratch, step);
        if (outcome.ok) {
          const bytes = Buffer.byteLength(outcome.remediation.patch.unifiedDiff);
          if (totalBytes + bytes > MAX_PATCH_BYTES) {
            await scratch.dropLastCommit();
            outcomes.push({
              ok: false,
              step,
              code: 'ABSTAIN_PATCH_TOO_LARGE',
              detail: `The combined dependency patches would exceed ${MAX_PATCH_BYTES / 1024} KiB.`,
            });
            continue;
          }
          totalBytes += bytes;
        }
        outcomes.push(outcome);
      }
    } finally {
      await head.removeWorktree(scratchDir).catch(() => undefined);
    }
    return outcomes;
  }

  /**
   * Updates of direct dependencies that get rid of vulnerable packages they bring along, for the
   * packages that cannot be updated by themselves (ADR-049). Each one is tried on top of `built` and
   * is always the newest release of its kind of step, patch before minor. Only what works is
   * returned; `allows` is the policy.
   */
  async parentUpdates(
    head: Workspace,
    scratchDir: string,
    headSha: string,
    built: readonly DependencyRemediation[],
    pinned: readonly PinnedPackage[],
    allows: (plan: DependencyPlan, about: PinnedPackage) => boolean,
    now: () => number = Date.now,
  ): Promise<ChainStep[]> {
    const start = now();
    const scratch = await head.addWorktree(scratchDir, headSha);
    const found: ChainStep[] = [];
    try {
      for (const r of built) {
        const error = await scratch.applyPatch(r.patch.unifiedDiff);
        if (error !== null) return [];
        await scratch.commitAll(r.id);
      }
      const keyOf = (p: { lockfilePath: string; packageName: string }): string =>
        `${p.lockfilePath}|${p.packageName}`;
      const taken = new Set(built.map((r) => keyOf(r.plan)));
      const bytesOf = (r: DependencyRemediation): number => Buffer.byteLength(r.patch.unifiedDiff);
      let totalBytes = built.reduce((sum, r) => sum + bytesOf(r), 0);
      for (const pin of pinned) {
        const lock = join(scratch.dir, pin.lockfilePath);
        const before = lockVersions(await readFile(lock, 'utf8'), pin.packageName);
        // Finds no dependency when an update made for another package has done it already.
        for await (const parent of this.parentPlans(scratch, pin)) {
          if (found.length >= MAX_PARENT_UPDATES || now() - start > PARENT_WINDOW_MS) return found;
          if (taken.has(keyOf(parent)) || !allows(parent, pin)) continue;
          const attempt = { plan: parent, findingIds: pin.findingIds };
          const outcome = await this.applyStep(scratch, attempt);
          if (!outcome.ok) continue;
          const bytes = totalBytes + bytesOf(outcome.remediation);
          const after = lockVersions(await readFile(lock, 'utf8'), pin.packageName);
          if (bytes <= MAX_PATCH_BYTES && (await this.isRid(pin, before, after))) {
            totalBytes = bytes;
            taken.add(keyOf(parent));
            found.push(attempt);
            break;
          }
          await scratch.dropLastCommit();
        }
      }
      return found;
    } finally {
      await head.removeWorktree(scratchDir).catch(() => undefined);
    }
  }

  /** The updates worth trying to get rid of the vulnerable versions of a package, in order. */
  private async *parentPlans(
    scratch: Workspace,
    pin: PinnedPackage,
  ): AsyncGenerator<DependencyPlan> {
    const lockText = await readFile(join(scratch.dir, pin.lockfilePath), 'utf8');
    const newestMs = this.o.newestReleaseMs(
      await projectMinReleaseAgeDays(join(scratch.dir, pin.projectDir)),
    );
    const parents = directDependents(lockText, pin.packageName, new Set(pin.versions)).filter(
      (d) => specStyle(d.spec) !== null,
    );
    for (const d of parents.slice(0, MAX_PARENTS_TRIED)) {
      const known = await this.catalog.candidates(d.packageName, d.from).catch(() => []);
      const newestFirst = known
        .filter((c) => isCleanRelease(c) && Date.parse(c.publishedAt ?? '') <= newestMs)
        .sort((a, b) => compareVersions(b.version, a.version));
      for (const jump of ['patch', 'minor'] as const) {
        const to = newestFirst.find((c) => classifyJump(d.from, c.version) === jump);
        if (to?.publishedAt === undefined) continue;
        yield {
          kind: 'dependency',
          packageName: d.packageName,
          lockfilePath: pin.lockfilePath,
          projectDir: pin.projectDir,
          from: d.from,
          to: to.version,
          jump,
          direct: true,
          group: d.group,
          style: specStyle(d.spec) ?? 'exact',
          advisories: pin.advisories,
          updatedFor: `${pin.packageName}@${pin.versions.join(', ')}`,
          publishedAt: to.publishedAt,
        };
      }
    }
  }

  /** Whether every vulnerable version is gone and none that came instead is known to be bad. */
  private async isRid(
    { packageName, versions }: PinnedPackage,
    before: ReadonlySet<string>,
    after: ReadonlySet<string>,
  ): Promise<boolean> {
    if (versions.some((v) => after.has(v))) return false;
    const added = [...after].filter((v) => !before.has(v));
    if (added.length === 0) return true;
    const known = await this.catalog.candidates(packageName, versions[0] ?? '').catch(() => []);
    return added.every((v) => known.some((c) => c.version === v && !c.vulnerable));
  }

  /**
   * The newest release that makes the same kind of jump as `plan`, for when the minimal one brings
   * another vulnerability along (ADR-048). `undefined` when there is none or it cannot be known.
   */
  async newerPlan(checkoutDir: string, plan: DependencyPlan): Promise<DependencyPlan | undefined> {
    const newestMs = this.o.newestReleaseMs(
      await projectMinReleaseAgeDays(join(checkoutDir, plan.projectDir)),
    );
    const known = await this.catalog.candidates(plan.packageName, plan.from).catch(() => []);
    const [newest] = known
      .filter(
        (c) =>
          isCleanRelease(c) &&
          compareVersions(c.version, plan.to) > 0 &&
          classifyJump(plan.from, c.version) === plan.jump &&
          Date.parse(c.publishedAt ?? '') <= newestMs,
      )
      .sort((a, b) => compareVersions(b.version, a.version));
    return newest && retargeted(plan, newest);
  }

  /**
   * The clean release npm moved the package to instead of the target. It happens when the target is
   * a backport: a higher version was already published, and `npm update` takes the highest.
   */
  private async landedPlan(
    plan: DependencyPlan,
    before: ReadonlySet<string>,
    after: ReadonlySet<string>,
  ): Promise<DependencyPlan | undefined> {
    if (after.has(plan.from)) return undefined;
    const moved = [...after].filter((v) => !before.has(v));
    const known = await this.catalog.candidates(plan.packageName, plan.from).catch(() => []);
    const [highest] = known
      .filter((c) => moved.includes(c.version) && isCleanRelease(c))
      .sort((a, b) => compareVersions(b.version, a.version));
    return highest && retargeted(plan, highest);
  }

  private npmArgs(plan: DependencyPlan, cutoff: string): string[] {
    const before = `--before=${cutoff}`;
    const common = ['--package-lock-only', ...npmFlags(this.registry), before];
    if (plan.direct && plan.style !== 'in-range') {
      const style =
        plan.style === 'exact'
          ? ['--save-exact']
          : [`--save-prefix=${plan.style === 'tilde' ? '~' : '^'}`];
      return ['install', `${plan.packageName}@${plan.to}`, ...style, ...common];
    }
    // Transitive and loosely-ranged dependencies move inside their declared ranges only.
    return ['update', plan.packageName, ...common];
  }

  private async applyStep(scratch: Workspace, step: ChainStep): Promise<ChainOutcome> {
    const plan = step.plan;
    const cwd = join(scratch.dir, plan.projectDir);
    const fail = (code: AbstentionCode, detail: string): ChainOutcome => ({
      ok: false,
      step,
      code,
      detail,
    });
    const notResolvable = plan.direct
      ? 'ABSTAIN_NO_ELIGIBLE_VERSION'
      : 'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE';
    const update = (cutoff: string): Promise<ToolResult> =>
      runNpm(this.o.runner, cwd, this.npmArgs(plan, cutoff), {
        timeoutMs: NPM_TIMEOUT_MS,
        maxOutputBytes: 4 * 1024 * 1024,
      });
    const lock = join(cwd, 'package-lock.json');
    const before = lockVersions(await readFile(lock, 'utf8'), plan.packageName);
    let res = await update(plan.publishedAt);
    // The exact time comes first: it is what makes `npm update` land on the target.
    const publishedMs = Date.parse(plan.publishedAt);
    const newestMs = this.o.newestReleaseMs(await projectMinReleaseAgeDays(cwd));
    const laterMs = Math.min(publishedMs + SIBLING_MARGIN_MS, newestMs);
    if (
      res.exitCode !== 0 &&
      !res.timedOut &&
      laterMs > publishedMs &&
      /\b(?:ETARGET|ENOVERSIONS)\b/.test(res.stderr)
    ) {
      await scratch.reset();
      res = await update(new Date(laterMs).toISOString());
    }
    if (res.exitCode !== 0 || res.timedOut) {
      await scratch.reset();
      const line = (
        res.stderr
          .trim()
          .split('\n')
          .find((l) => /^npm (error|ERR!)/.test(l)) ?? ''
      )
        .replace(/^npm (error|ERR!)\s*/, '')
        .slice(0, 200);
      const network = /ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|E401|E403|ECONNREFUSED/.test(
        res.stderr,
      );
      return fail(
        network ? 'ABSTAIN_REGISTRY_UNREACHABLE' : 'ABSTAIN_UPDATE_FAILED',
        `npm could not carry out the update${line ? `: ${line}` : res.timedOut ? ': timed out' : ''}.`,
      );
    }
    const resolved = lockVersions(await readFile(lock, 'utf8'), plan.packageName);
    if (!resolved.has(plan.to)) {
      await scratch.reset();
      const landed = await this.landedPlan(plan, before, resolved);
      return {
        ok: false,
        step,
        code: notResolvable,
        detail: `npm resolved ${plan.packageName} to ${[...resolved].join(', ') || 'nothing'}, not ${plan.to}; the target is outside the declared ranges.`,
        ...(landed ? { landed } : {}),
      };
    }
    const unifiedDiff = await scratch.diff();
    if (unifiedDiff.trim() === '') {
      return fail(notResolvable, `npm left the lockfile unchanged for ${plan.packageName}.`);
    }
    await scratch.commitAll(`remediation ${plan.packageName}@${plan.to}`);
    const patch: Patch = {
      unifiedDiff,
      sha256: sha256Hex(unifiedDiff),
      changedFiles: changedFiles(unifiedDiff),
      changedLines: countChangedLines(unifiedDiff),
    };
    return {
      ok: true,
      step,
      remediation: {
        id: remediationId(plan),
        findingIds: [...step.findingIds].sort(),
        remediatorId: 'npm-dependency',
        plan,
        patch,
        commitMessage: commitMessage(plan),
        verification: [],
        status: 'candidate',
      },
    };
  }
}

/** Installed versions of `name` in a lockfile (every copy). */
export function lockVersions(lockText: string, name: string): Set<string> {
  const doc = JSON.parse(lockText) as { packages?: Record<string, { version?: string }> };
  const out = new Set<string>();
  for (const [key, entry] of Object.entries(doc.packages ?? {})) {
    if (key === '') continue;
    const idx = key.lastIndexOf('node_modules/');
    if (idx !== -1 && key.slice(idx + 'node_modules/'.length) === name && entry.version) {
      out.add(entry.version);
    }
  }
  return out;
}
