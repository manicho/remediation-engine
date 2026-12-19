import { compareSeverity, isDependencyLocation } from '../domain/index.ts';
import type { Decision, EffectiveConfig, Finding, SqliFacts } from '../domain/index.ts';

/** P2 (docs §8.2): whether the agent may be asked about a finding. Model opinions play no part. */
export function decideSqli(finding: Finding, facts: SqliFacts, config: EffectiveConfig): Decision {
  const findingId = finding.id;
  if (!config.codeRemediation.sqli.enabled) {
    return {
      findingId,
      action: 'abstain',
      code: 'ABSTAIN_REMEDIATION_DISABLED',
      detail: 'SQL injection remediation is disabled in the configuration.',
    };
  }
  if (!facts.ok) return { findingId, action: 'abstain', code: facts.code, detail: facts.detail };
  return { findingId, action: 'remediate', remediatorId: 'sqli-parameterize', plan: facts.plan };
}

/**
 * At most `max` agent remediations per pull request, chosen in a deterministic order: severity,
 * then path, then line (docs §8.4).
 */
export function applyAgentCap(
  decisions: readonly Decision[],
  findings: readonly Finding[],
  max: number,
): Decision[] {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const line = (f: Finding): number =>
    isDependencyLocation(f.location) ? 0 : f.location.startLine;
  const path = (f: Finding): string =>
    isDependencyLocation(f.location) ? '' : f.location.filePath;
  const agentIds = decisions
    .filter((d) => d.action === 'remediate' && d.remediatorId === 'sqli-parameterize')
    .map((d) => byId.get(d.findingId) as Finding)
    .sort(
      (a, b) =>
        compareSeverity(b.severity, a.severity) ||
        path(a).localeCompare(path(b)) ||
        line(a) - line(b) ||
        a.id.localeCompare(b.id),
    )
    .map((f) => f.id);
  const over = new Set(agentIds.slice(max));
  return decisions.map((d) =>
    over.has(d.findingId)
      ? {
          findingId: d.findingId,
          action: 'abstain',
          code: 'ABSTAIN_AGENT_CAP_REACHED',
          detail: `Only ${max} agent remediations are attempted per pull request.`,
        }
      : d,
  );
}
