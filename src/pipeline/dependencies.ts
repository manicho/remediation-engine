import { compareVersions } from '../domain/index.ts';
import type {
  AbstainDecision,
  Decision,
  DependencyFacts,
  DependencyPlan,
  EffectiveConfig,
  Remediation,
} from '../domain/index.ts';
import { minReleaseAgeDays, minorStepProblem } from '../policy/index.ts';
import type { ChainOutcome, ChainStep } from '../remediation/index.ts';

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
  const order = ({ plan }: ChainStep): string =>
    `${plan.jump === 'minor' ? 1 : 0}|${plan.lockfilePath}|${plan.packageName}`;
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

/** Findings whose remediation could not be built fall back to an abstention with the reason. */
export function applyChainOutcomes(
  decisions: readonly Decision[],
  outcomes: readonly ChainOutcome[],
): { decisions: Decision[]; candidates: Remediation[] } {
  const failed = new Map<string, AbstainDecision>();
  const candidates: Remediation[] = [];
  for (const o of outcomes) {
    if (o.ok) {
      candidates.push(o.remediation);
      continue;
    }
    for (const id of o.step.findingIds) {
      failed.set(id, { findingId: id, action: 'abstain', code: o.code, detail: o.detail });
    }
  }
  return { decisions: decisions.map((d) => failed.get(d.findingId) ?? d), candidates };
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
