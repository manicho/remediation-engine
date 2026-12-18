import { isDependencyLocation } from '../domain/index.ts';
import type { Decision, Finding, ModeReason, RunRecord } from '../domain/index.ts';

export const SUMMARY_MARKER = '<!-- remediation-engine:summary -->';
const MAX_ROWS = 50;

/** Inline code that cannot break out of its span nor trigger @mentions or links. */
function code(value: string): string {
  const clean = value
    .replace(/[`\r\n]+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
  return clean === '' ? '' : `\`${clean}\``;
}

/** Plain table cell: pipes and line breaks neutralised. Only for engine-authored text. */
function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

const SEVERITY_ICON: Record<string, string> = {
  critical: '🔴',
  high: '🟠',
  medium: '🟡',
  low: '🔵',
  info: '⚪',
};

const CATEGORY_LABEL: Record<string, string> = {
  'security.dependency.vulnerable': 'Vulnerable dependency',
  'security.sqli': 'SQL injection',
  'security.xss': 'Cross-site scripting',
  'security.command-injection': 'Command injection',
  'security.path-traversal': 'Path traversal',
  'security.secret': 'Exposed secret',
};

const MODE_TEXT: Record<ModeReason, string> = {
  SKIP_DRAFT: 'The pull request is a draft.',
  SKIP_LABEL: 'The pull request carries the `remediation-engine:skip` label.',
  SKIP_REMEDIATION_BRANCH: 'The pull request comes from a remediation branch of the engine.',
  DETECT_ONLY_FORK: 'Pull requests from forks only receive detection; no secrets are available.',
  DETECT_ONLY_DEPENDENCY_BOT: 'Pull requests from dependency-update bots only receive detection.',
  DETECT_ONLY_CONFIG_INVALID:
    'The configuration on the base branch is invalid; the engine fails closed to detection only.',
};

function locationText(f: Finding): string {
  if (isDependencyLocation(f.location)) {
    const l = f.location;
    return `${code(l.lockfilePath)} › ${code(`${l.packageName}@${l.version}`)}`;
  }
  return code(`${f.location.filePath}:${f.location.startLine}`);
}

function sourceText(f: Finding): string {
  if (f.evidence.advisories?.length) {
    return `${f.source.analyzerId} (${f.evidence.advisories.map((a) => code(a.id)).join(', ')})`;
  }
  return `${f.source.analyzerId} ${code(f.source.ruleId)}`;
}

function decisionText(d: Decision | undefined): string {
  if (!d) return '—';
  return `Detection only (${code(d.code)})`;
}

export function statusLine(run: RunRecord): string {
  if (run.mode === 'SKIP') return `ℹ️ **Skipped** — ${MODE_TEXT[run.modeReason as ModeReason]}`;
  const n = run.findings.new.length;
  const failed = run.analyzers.some((a) => a.status === 'failed' || a.status === 'timed_out');
  if (run.mode === 'DETECT_ONLY') {
    const base = `ℹ️ **Detection only** — ${run.modeReason ? MODE_TEXT[run.modeReason] : ''}`;
    return n === 0 ? `${base} No new findings.` : `${base} ${n} new finding${n === 1 ? '' : 's'}.`;
  }
  if (n === 0) {
    return failed
      ? '⚠️ **No new findings were reported, but some analyzers did not complete** (see limitations).'
      : '✅ **No new findings** introduced by this pull request.';
  }
  return `⚠️ **${n} new finding${n === 1 ? '' : 's'}** introduced by this pull request (detection only in this version).`;
}

function findingsTable(run: RunRecord): string[] {
  const byId = new Map(run.decisions.map((d) => [d.findingId, d]));
  const sorted = [...run.findings.new].sort(
    (a, b) => rank(b.severity) - rank(a.severity) || a.id.localeCompare(b.id),
  );
  const lines = [
    '| Finding | Category | Severity | Location | Source | Decision |',
    '|---|---|---|---|---|---|',
  ];
  for (const f of sorted.slice(0, MAX_ROWS)) {
    lines.push(
      `| ${cell(f.title)} | ${cell(CATEGORY_LABEL[f.category] ?? f.category)} | ${SEVERITY_ICON[f.severity] ?? ''} ${f.severity} | ${locationText(f)} | ${sourceText(f)} | ${decisionText(byId.get(f.id))} |`,
    );
  }
  if (sorted.length > MAX_ROWS) {
    lines.push(
      '',
      `… and ${sorted.length - MAX_ROWS} more (see the job summary and \`remediation-run.json\`).`,
    );
  }
  return lines;
}

const RANKS: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };
const rank = (s: string): number => RANKS[s] ?? 0;

function secretAdvice(run: RunRecord): string[] {
  return run.findings.new.some((f) => f.category === 'security.secret')
    ? [
        '',
        '> 🔑 **A possible secret was committed.** The value is never shown. Treat it as compromised: rotate it, then remove it from the history if needed.',
      ]
    : [];
}

function configSection(run: RunRecord): string[] {
  if (run.config.status !== 'invalid') return [];
  return [
    '',
    '### Configuration error',
    `\`.github/remediation-engine.yml\` on the base branch (${code(run.config.sourceSha.slice(0, 7))}) is invalid, so defaults apply and nothing is remediated:`,
    ...(run.config.errors ?? []).slice(0, 10).map((e) => `- ${code(e)}`),
  ];
}

function limitations(run: RunRecord): string[] {
  const items: string[] = [];
  for (const a of run.analyzers) {
    if (a.status === 'failed' || a.status === 'timed_out') {
      items.push(
        `- ${a.id} ${a.status === 'timed_out' ? 'timed out' : 'failed'}; its categories were not evaluated${a.note ? `: ${code(a.note.slice(0, 200))}` : ''}.`,
      );
    }
  }
  for (const e of run.errors)
    items.push(`- ${code(e.code)} (${e.stage}): ${code(e.message.slice(0, 200))}`);
  return items.length === 0 ? [] : ['', '### Limitations', ...items];
}

function preexisting(run: RunRecord): string[] {
  const { count, byCategory } = run.findings.preexistingSummary;
  if (count === 0) return [];
  const rows = Object.entries(byCategory).map(([c, n]) => `- ${CATEGORY_LABEL[c] ?? c}: ${n}`);
  return [
    '',
    '<details>',
    `<summary>${count} pre-existing finding${count === 1 ? '' : 's'} (not introduced by this pull request, not acted upon)</summary>`,
    '',
    ...rows,
    '',
    '</details>',
  ];
}

function metadataBlock(run: RunRecord): string {
  const meta = {
    schemaVersion: run.schemaVersion,
    runId: run.run.id,
    headSha: run.pullRequest.headSha,
    ...(run.pullRequest.mergeBaseSha ? { mergeBaseSha: run.pullRequest.mergeBaseSha } : {}),
    mode: run.mode,
    findings: run.findings.new.map((f) => f.id),
    remediations: [],
  };
  return `<!-- remediation-engine:metadata\n${JSON.stringify(meta).replace(/--/g, '-\\u002d')}\n-->`;
}

function footer(run: RunRecord): string {
  const link = run.run.url ? `[run ${run.run.id}](${run.run.url})` : `run ${run.run.id}`;
  return `<sub>Analyzed revision ${code(run.pullRequest.headSha.slice(0, 7))}${run.pullRequest.mergeBaseSha ? ` (merge-base ${code(run.pullRequest.mergeBaseSha.slice(0, 7))})` : ''} · ${link} · Remediation Engine v${run.engine.version}</sub>`;
}

/** The single, sticky comment of the original pull request (docs §21.2). */
export function renderComment(run: RunRecord): string {
  const lines = [SUMMARY_MARKER, '## 🔒 Remediation Engine', '', statusLine(run)];
  if (run.findings.new.length > 0) lines.push('', ...findingsTable(run), ...secretAdvice(run));
  lines.push(
    ...configSection(run),
    ...limitations(run),
    ...preexisting(run),
    '',
    footer(run),
    metadataBlock(run),
  );
  return lines.join('\n');
}

/** Job summary: the comment plus analyzer details and cost (docs §21.3). */
export function renderJobSummary(run: RunRecord): string {
  const lines = [
    '## 🔒 Remediation Engine',
    '',
    statusLine(run),
    ...(run.findings.new.length > 0 ? ['', ...findingsTable(run), ...secretAdvice(run)] : []),
    ...configSection(run),
    ...limitations(run),
    ...preexisting(run),
  ];
  if (run.analyzers.length > 0) {
    lines.push(
      '',
      '### Analyzers',
      '',
      '| Analyzer | Version | Status | Duration |',
      '|---|---|---|---|',
    );
    for (const a of run.analyzers) {
      lines.push(
        `| ${cell(a.id)}${a.note ? ` (${cell(a.note.split(':')[0] ?? '')})` : ''} | ${code(a.version)} | ${a.status} | ${(a.durationMs / 1000).toFixed(1)} s |`,
      );
    }
  }
  const minutes = Object.values(run.cost.actionsMinutesByJob).reduce((s, m) => s + m, 0);
  lines.push(
    '',
    `<sub>Cost: ${minutes.toFixed(1)} Actions minutes · ${run.cost.agentTokens.input + run.cost.agentTokens.output} model tokens (~$${run.cost.estimatedAgentCostUsd.toFixed(2)})</sub>`,
    '',
    footer(run),
  );
  return lines.join('\n');
}
