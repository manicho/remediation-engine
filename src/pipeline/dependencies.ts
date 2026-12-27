import { compareVersions } from '../domain/index.ts';
import type {
  AbstainDecision,
  Decision,
  DependencyPlan,
  EffectiveConfig,
  Remediation,
} from '../domain/index.ts';
import { minReleaseAgeDays } from '../policy/index.ts';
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
  const order = ([key, g]: [string, { plan: DependencyPlan }]): string =>
    `${g.plan.jump === 'minor' ? 1 : 0}|${key}`;
  return [...groups.entries()]
    .sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0))
    .map(([, g]) => ({ plan: g.plan, findingIds: g.findingIds.sort() }));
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
