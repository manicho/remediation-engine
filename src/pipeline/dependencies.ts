import { compareVersions } from '../domain/index.ts';
import type {
  AbstainDecision,
  AbstentionCode,
  Decision,
  DependencyFacts,
  DependencyPlan,
  EffectiveConfig,
  Remediation,
} from '../domain/index.ts';
import { minReleaseAgeDays, minorStepProblem } from '../policy/index.ts';
import type { ChainOutcome, ChainStep, PinnedPackage } from '../remediation/index.ts';

/**
 * One remediation per package and lockfile: findings of the same package (for example two vulnerable
 * copies) share the highest target any of them needs, which clears all of them (ADR-016).
 * Steps are ordered by jump (patch steps first), lockfile and package, so that the commit chain is
 * deterministic and dropping every minor step later leaves an intact prefix (ADR-017).
 */
export function groupSteps(decisions: readonly Decision[]): ChainStep[] {
  const groups = new Map<string, { plan: DependencyPlan; findingIds: string[] }>();
  for (const d of decisions) {
    if (d.action !== 'remediate' || d.plan.kind !== 'dependency') continue;
    const key = `${d.plan.lockfilePath}|${d.plan.packageName}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { plan: d.plan, findingIds: [d.findingId] });
    else {
      g.findingIds.push(d.findingId);
      if (compareVersions(d.plan.to, g.plan.to) > 0) g.plan = d.plan;
    }
  }
  return inChainOrder(
    [...groups.values()].map((g) => ({ plan: g.plan, findingIds: g.findingIds.sort() })),
  );
}

function inChainOrder(steps: readonly ChainStep[]): ChainStep[] {
  // Updates made for another package go last: they change the most, and the rest must stand alone.
  const rank = (plan: DependencyPlan): number =>
    plan.updatedFor !== undefined ? 2 : plan.jump === 'minor' ? 1 : 0;
  const order = ({ plan }: ChainStep): string =>
    `${rank(plan)}|${plan.lockfilePath}|${plan.packageName}`;
  return [...steps].sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
}

/**
 * What to do with the steps npm took to another clean release than the target (ADR-048). The policy
 * judges that release too, since it may be a minor step where the target was a patch. Returns the
 * outcomes that stay and, when a release was accepted, the whole chain to build again.
 */
export function judgeLanded(
  outcomes: readonly ChainOutcome[],
  facts: ReadonlyMap<string, DependencyFacts>,
  config: EffectiveConfig,
): { kept: ChainOutcome[]; rebuild: ChainStep[] } {
  const kept: ChainOutcome[] = [];
  const accepted: ChainStep[] = [];
  for (const o of outcomes) {
    const about = facts.get(o.step.findingIds[0] ?? '');
    if (o.ok || !o.landed || !about) {
      kept.push(o);
      continue;
    }
    const problem =
      o.landed.jump === 'minor' ? minorStepProblem(about, config, o.landed.to) : undefined;
    if (problem) kept.push({ ok: false, step: o.step, ...problem });
    else accepted.push({ ...o.step, plan: o.landed });
  }
  const built = kept.flatMap((o) => (o.ok ? [o.step] : []));
  return { kept, rebuild: accepted.length > 0 ? inChainOrder([...built, ...accepted]) : [] };
}

/** Why a package that is not a direct dependency may need an update of the one that brings it. */
const NOT_BY_ITSELF: ReadonlySet<string> = new Set<AbstentionCode>([
  'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE',
  'ABSTAIN_MINOR_REQUIRES_TESTS',
  'ABSTAIN_MINOR_DISABLED',
]);

/** The packages that only an update of the direct dependency that brings them could fix (ADR-049). */
export function pinnedPackages(
  decisions: readonly Decision[],
  facts: ReadonlyMap<string, DependencyFacts>,
): PinnedPackage[] {
  const groups = new Map<string, DependencyFacts[]>();
  const ids = new Map<string, string[]>();
  for (const d of decisions) {
    const f = facts.get(d.findingId);
    if (d.action !== 'abstain' || !NOT_BY_ITSELF.has(d.code) || !f || f.direct) continue;
    const key = `${f.lockfilePath}|${f.packageName}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
    ids.set(key, [...(ids.get(key) ?? []), d.findingId]);
  }
  return [...groups].flatMap(([key, all]) => {
    const first = all[0];
    if (!first) return [];
    const { packageName, lockfilePath, projectDir } = first;
    return {
      packageName,
      lockfilePath,
      projectDir,
      versions: [...new Set(all.map((f) => f.from))].sort(compareVersions),
      advisories: [...new Set(all.flatMap((f) => f.advisoryIds))].sort(),
      findingIds: (ids.get(key) ?? []).sort(),
    };
  });
}

/**
 * Adds the updates found for `pinnedPackages` to the outcomes of the chain once it has been built
 * again with them. An update that could not be built leaves the abstention it was meant to replace.
 */
export function withParentUpdates(
  outcomes: readonly ChainOutcome[],
  rebuilt: readonly ChainOutcome[],
): ChainOutcome[] {
  const fixed = new Set(rebuilt.flatMap((o) => (o.ok ? o.step.findingIds : [])));
  return [
    ...rebuilt.filter((o) => o.ok || o.step.plan.updatedFor === undefined),
    ...outcomes.filter((o) => !o.ok && !o.step.findingIds.some((id) => fixed.has(id))),
  ];
}

export function chainWith(
  outcomes: readonly ChainOutcome[],
  updates: readonly ChainStep[],
): ChainStep[] {
  return inChainOrder([...outcomes.flatMap((o) => (o.ok ? [o.step] : [])), ...updates]);
}

/** Findings whose remediation could not be built fall back to an abstention with the reason. */
export function applyChainOutcomes(
  decisions: readonly Decision[],
  outcomes: readonly ChainOutcome[],
): { decisions: Decision[]; candidates: Remediation[] } {
  const failed = new Map<string, AbstainDecision>();
  /** The plan that was built may not be the one the policy proposed (ADR-048, ADR-049). */
  const planned = new Map<string, DependencyPlan>();
  const candidates: Remediation[] = [];
  for (const o of outcomes) {
    if (o.ok) {
      candidates.push(o.remediation);
      for (const id of o.step.findingIds) planned.set(id, o.remediation.plan);
      continue;
    }
    for (const id of o.step.findingIds) {
      failed.set(id, { findingId: id, action: 'abstain', code: o.code, detail: o.detail });
    }
  }
  return {
    decisions: decisions.map((d) => {
      const plan = planned.get(d.findingId);
      return plan
        ? { findingId: d.findingId, action: 'remediate', remediatorId: 'npm-dependency', plan }
        : (failed.get(d.findingId) ?? d);
    }),
    candidates,
  };
}

/**
 * Nothing published after this moment is old enough, given the configuration and the
 * `min-release-age` of the project the update is for.
 */
export function newestReleaseMs(
  config: EffectiveConfig,
  now: Date,
): (projectDays?: number) => number {
  return (projectDays) => now.getTime() - minReleaseAgeDays(config, projectDays) * 86_400_000;
}
