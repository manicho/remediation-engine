import { compareVersions } from '../domain/index.ts';
import type { AbstainDecision, Decision, DependencyPlan, Remediation } from '../domain/index.ts';
import type { ChainOutcome, ChainStep } from '../remediation/index.ts';

/**
 * One remediation per package and lockfile: findings of the same package (for example two vulnerable
 * copies) share the highest target any of them needs, which clears all of them (ADR-016).
 * Steps are ordered by lockfile and package so that the commit chain is deterministic.
 */
export function groupSteps(decisions: readonly Decision[]): ChainStep[] {
  const groups = new Map<string, { plan: DependencyPlan; findingIds: string[] }>();
  for (const d of decisions) {
    if (d.action !== 'remediate') continue;
    const key = `${d.plan.lockfilePath}|${d.plan.packageName}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { plan: d.plan, findingIds: [d.findingId] });
    else {
      g.findingIds.push(d.findingId);
      if (compareVersions(d.plan.to, g.plan.to) > 0) g.plan = d.plan;
    }
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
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
