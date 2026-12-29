import { isDependencyLocation, isParentUpdate, projectDirOf, projectsOf } from '../domain/index.ts';
import type {
  Decision,
  Escalation,
  EscalationReason,
  Finding,
  ModeReason,
  Remediation,
  RunRecord,
  VerificationResult,
} from '../domain/index.ts';

export const SUMMARY_MARKER = '<!-- remediation-engine:summary -->';
const MAX_ROWS = 50;

/** Plain-language meaning of the codes a reader can meet in a report (docs Annex A). */
const CODE_TEXT: Record<string, string> = {
  DETECT_ONLY_CATEGORY: 'detection only in this version',
  DETECT_ONLY_FORK: 'pull request from a fork',
  DETECT_ONLY_DEPENDENCY_BOT: 'pull request from a dependency bot',
  DETECT_ONLY_CONFIG_INVALID: 'invalid configuration',
  ABSTAIN_EXCLUDED_PATH: 'path excluded by the configuration',
  ABSTAIN_BELOW_SEVERITY_THRESHOLD: 'below the configured severity threshold',
  ABSTAIN_MAJOR_UPGRADE: 'the fix needs a major upgrade',
  ABSTAIN_MINOR_DISABLED: 'the fix needs a minor upgrade, disabled by the configuration',
  ABSTAIN_MINOR_REQUIRES_TESTS: 'the fix needs a minor upgrade, which requires passing tests',
  ABSTAIN_NO_FIX_AVAILABLE: 'no fixed version is published',
  ABSTAIN_NO_ELIGIBLE_VERSION: 'no eligible fixed version (prerelease, deprecated or vulnerable)',
  ABSTAIN_RELEASE_TOO_RECENT: 'the fixed version is too recent',
  ABSTAIN_TRANSITIVE_NOT_RESOLVABLE: 'the fix is outside the ranges the parents declare',
  ABSTAIN_UPDATE_FAILED: 'npm could not carry out the update',
  ABSTAIN_UNSUPPORTED_LOCKFILE: 'unsupported lockfile version',
  ABSTAIN_NPM_WORKSPACES_UNSUPPORTED: 'npm workspaces are not supported',
  ABSTAIN_REGISTRY_UNREACHABLE: 'the registry or OSV could not be reached',
  ABSTAIN_REMEDIATION_DISABLED: 'this kind of remediation is disabled',
  ABSTAIN_DEV_DEPENDENCY_EXCLUDED: 'devDependencies are excluded by the configuration',
  ABSTAIN_UNSUPPORTED_RANGE: 'the declared version range is not supported',
  ABSTAIN_PATCH_TOO_LARGE: 'the patch is too large',
  ABSTAIN_PATTERN_NOT_SUPPORTED: 'this form of query has no supported automatic fix',
  ABSTAIN_IDENTIFIER_POSITION: 'an identifier is interpolated, which cannot be a parameter',
  ABSTAIN_MULTIPLE_STATEMENTS: 'the query holds more than one statement',
  ABSTAIN_QUERY_BUILT_ELSEWHERE: 'the query is built outside the flagged call',
  ABSTAIN_SECRET_IN_CONTEXT: 'the code holds a possible secret, so it was not sent to the model',
  ABSTAIN_PROVIDER_NOT_CONFIGURED: 'no Anthropic API key was provided',
  ABSTAIN_AGENT_CAP_REACHED: 'the limit of agent fixes per pull request was reached',
  ABSTAIN_AGENT_DECLINED: 'the model declined to propose a fix',
  ABSTAIN_AGENT_REFUSED: 'the provider refused the request',
  ABSTAIN_AGENT_INVALID_OUTPUT: 'the model did not return a valid proposal',
  ABSTAIN_AGENT_UNAVAILABLE: 'the model provider did not answer the request',
  DISCARD_VERIFICATION_FAILED: 'a mandatory verification failed',
  DISCARD_VERIFICATION_NOT_RUN: 'a mandatory verification did not run',
  DISCARD_NEW_FINDING_INTRODUCED: 'the fix would introduce a new finding',
  DISCARD_COMBINED_REGRESSION: 'the combined fixes cause a regression',
  PUBLISH_SKIPPED_STALE_HEAD: 'the pull request changed during the run',
  PUBLISH_SKIPPED_PR_CLOSED: 'the pull request was closed during the run',
  PUBLISH_SKIPPED_FOREIGN_COMMITS: 'the remediation branch has commits the engine did not make',
  PUBLISH_BLOCKED_BY_RULES:
    'repository rules or settings block the remediation branch or pull request',
  PUBLISH_APP_UNAVAILABLE:
    '`publish.identity` is `github-app`, but no token of the GitHub App could be created',
};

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

/** A remediation counts as verified only when every mandatory check it carries passed (V11). */
export function isVerified(r: Remediation): boolean {
  return (
    r.status === 'verified' &&
    r.verification.some((v) => v.mandatory) &&
    r.verification.filter((v) => v.mandatory).every((v) => v.status === 'Passed')
  );
}

function remediationFor(run: RunRecord, findingId: string): Remediation | undefined {
  const all = run.remediations.filter((r) => r.findingIds.includes(findingId));
  return all.find(isVerified) ?? all[0];
}

function isPublished(run: RunRecord): boolean {
  const p = run.publication.remediation;
  return p?.pullRequest !== undefined && ['created', 'updated', 'unchanged'].includes(p.status);
}

/** The provider's failure is what the reader can act on, so its detail replaces the general text. */
function abstentionText(d: Extract<Decision, { action: 'abstain' }>): string {
  return d.code === 'ABSTAIN_AGENT_UNAVAILABLE' && d.detail
    ? d.detail.replace(/\.$/, '')
    : (CODE_TEXT[d.code] ?? '');
}

function decisionText(run: RunRecord, d: Decision | undefined): string {
  if (!d) return '—';
  const r = remediationFor(run, d.findingId);
  // A finding the engine had no fix of its own for can go away with the update of another package.
  if (d.action === 'abstain' && !(r && isVerified(r))) {
    return d.code.startsWith('DETECT_ONLY')
      ? `Detection only (${code(d.code)})`
      : `Not remediated (${code(d.code)}: ${cell(abstentionText(d))}${d.agent ? `; ${code(d.agent.model)}${escalationText(d.agent.escalations)}` : ''})`;
  }
  if (!r) return 'Fix proposed';
  if (r.status === 'discarded') {
    return `Fix discarded (${code(r.discardCode ?? '')}: ${cell(CODE_TEXT[r.discardCode ?? ''] ?? '')})`;
  }
  const pr = run.publication.remediation;
  if (isVerified(r) && isPublished(run)) return `✅ Fixed in #${pr?.pullRequest}`;
  if (isVerified(r)) {
    return `Fix verified, not published (${code(pr?.code ?? '')}: ${cell(CODE_TEXT[pr?.code ?? ''] ?? '')})`;
  }
  return 'Fix not verified';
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
  const fixed = isPublished(run)
    ? new Set(run.remediations.filter(isVerified).flatMap((r) => r.findingIds)).size
    : 0;
  const pr = run.publication.remediation?.pullRequest;
  const plural = `${n} new finding${n === 1 ? '' : 's'}`;
  return fixed > 0 && pr !== undefined
    ? `⚠️ **${plural}** introduced by this pull request · **${fixed} remediated in #${pr}**`
    : `⚠️ **${plural}** introduced by this pull request; none could be remediated automatically.`;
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
      `| ${cell(f.title)} | ${cell(CATEGORY_LABEL[f.category] ?? f.category)} | ${SEVERITY_ICON[f.severity] ?? ''} ${f.severity} | ${locationText(f)} | ${sourceText(f)} | ${decisionText(run, byId.get(f.id))} |`,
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

function notRun(results: readonly VerificationResult[]): VerificationResult[] {
  return results.filter((v) => v.status === 'Not Run');
}

/** The dynamic checks of each project ('' = repository root), in the order they were recorded. */
function byProject(run: RunRecord): Map<string, VerificationResult[]> {
  const out = new Map<string, VerificationResult[]>();
  for (const v of run.combinedVerification) {
    const dir = v.projectDir ?? '';
    out.set(dir, [...(out.get(dir) ?? []), v]);
  }
  return out;
}

/** ` in …` for a dynamic check. The root needs no name when it is the only project. */
function whereText(run: RunRecord, v: VerificationResult): string {
  if (v.projectDir !== undefined) return ` in ${code(v.projectDir)}`;
  return v.executedIn === 'untrusted-dynamic' && byProject(run).size > 1
    ? ' in the repository root'
    : '';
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
  const pub = run.publication.remediation;
  if (pub && (pub.status === 'skipped' || pub.status === 'blocked') && pub.code) {
    items.push(
      `- Remediation not published (${code(pub.code)}: ${CODE_TEXT[pub.code] ?? ''})${pub.detail ? `: ${code(pub.detail.slice(0, 200))}` : ''}.`,
    );
  }
  for (const v of run.combinedVerification) {
    const what = `- ${v.checkId} ${CHECK_NAME[v.checkId]}${whereText(run, v)}`;
    if (v.reasonCode === 'BASELINE_ALREADY_FAILING') {
      items.push(
        `${what} fails with and without the fixes (${code(v.reasonCode)}); a regression there cannot be ruled out.`,
      );
    } else if (v.reasonCode === 'PASSED_ON_RETRY') {
      items.push(
        `${what} failed once with the fixes and passed when repeated (${code(v.reasonCode)}); it may be unstable.`,
      );
    }
  }
  const kept = new Set(projectsOf(run.remediations.filter((r) => r.status !== 'discarded')));
  const left = run.remediations.filter(
    (r) =>
      isParentUpdate(r) &&
      r.discardCode === 'DISCARD_COMBINED_REGRESSION' &&
      kept.has(projectDirOf(r.plan)),
  );
  if (left.length > 0) {
    const names = left.map((r) => code(r.plan.kind === 'dependency' ? r.plan.packageName : ''));
    items.push(`- The checks passed only without the update of ${names.join(', ')}.`);
  }
  const checks = [...run.combinedVerification, ...run.remediations.flatMap((r) => r.verification)];
  const missing = notRun(checks);
  if (missing.length > 0) {
    const byReason = new Map<string, Set<string>>();
    for (const v of missing) {
      const why = `did not run${whereText(run, v)} (${code(v.reasonCode)})`;
      byReason.set(why, (byReason.get(why) ?? new Set<string>()).add(v.checkId));
    }
    for (const [why, ids] of byReason) items.push(`- ${[...ids].join(', ')} ${why}.`);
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

export function metadataBlock(run: RunRecord): string {
  const meta = {
    schemaVersion: run.schemaVersion,
    runId: run.run.id,
    headSha: run.pullRequest.headSha,
    ...(run.pullRequest.mergeBaseSha ? { mergeBaseSha: run.pullRequest.mergeBaseSha } : {}),
    mode: run.mode,
    findings: run.findings.new.map((f) => f.id),
    remediations: run.remediations.map((r) => ({
      id: r.id,
      findings: r.findingIds,
      status: r.status,
      checks: Object.fromEntries(r.verification.map((v) => [v.checkId, v.status])),
    })),
  };
  return `<!-- remediation-engine:metadata\n${JSON.stringify(meta).replace(/--/g, '-\\u002d')}\n-->`;
}

function remediationLink(run: RunRecord): string[] {
  const p = run.publication.remediation;
  if (!p || p.pullRequest === undefined || !isPublished(run)) return [];
  return [
    '',
    `🔧 Review the proposed fixes in #${p.pullRequest}. Merging is always your decision.`,
  ];
}

function footer(run: RunRecord): string {
  const link = run.run.url ? `[run ${run.run.id}](${run.run.url})` : `run ${run.run.id}`;
  return `<sub>Analyzed revision ${code(run.pullRequest.headSha.slice(0, 7))}${run.pullRequest.mergeBaseSha ? ` (merge-base ${code(run.pullRequest.mergeBaseSha.slice(0, 7))})` : ''} · ${link} · Remediation Engine v${run.engine.version}</sub>`;
}

/** One line per project with the outcome of V8–V10, whether or not a second pull request exists. */
function dynamicLine(run: RunRecord): string[] {
  const projects = [...byProject(run)];
  if (projects.length === 0 || run.remediations.length === 0) return [];
  const outcome = (checks: readonly VerificationResult[]): string =>
    checks.map((v) => `${v.checkId} ${CHECK_NAME[v.checkId]}: ${resultCell(v)}`).join(' · ');
  const node = run.dynamicVerification ? `, Node.js ${run.dynamicVerification.nodeVersion}` : '';
  const title = '**Dynamic verification**';
  if (projects.length > 1) {
    return [
      '',
      `${title} (each project with its own fixes${node}):`,
      '',
      ...projects.map(([dir, checks]) => `- ${projectName(dir)}: ${outcome(checks)}`),
    ];
  }
  return projects.flatMap(([dir, checks]) => [
    '',
    `${title} (all fixes together${dir === '' ? '' : ` in ${code(dir)}`}${node}): ${outcome(checks)}`,
  ]);
}

const projectName = (dir: string): string => (dir === '' ? 'Repository root' : code(dir));

/** The single, sticky comment of the original pull request (docs §21.2). */
export function renderComment(run: RunRecord): string {
  const lines = [SUMMARY_MARKER, '## 🔒 Remediation Engine', '', statusLine(run)];
  if (run.findings.new.length > 0) lines.push('', ...findingsTable(run), ...secretAdvice(run));
  lines.push(
    ...remediationLink(run),
    ...dynamicLine(run),
    ...configSection(run),
    ...limitations(run),
    ...preexisting(run),
    '',
    footer(run),
    metadataBlock(run),
  );
  return lines.join('\n');
}

/** Estimate: the time of the engine in each job, rounded up as GitHub bills it. */
function actionsMinutes(run: RunRecord): string {
  const minutes = Object.values(run.cost.actionsMinutesByJob).reduce((s, m) => s + m, 0);
  return `≈ ${minutes} Actions minute${minutes === 1 ? '' : 's'}`;
}

/** Job summary: the comment plus analyzer details and cost (docs §21.3). */
export function renderJobSummary(run: RunRecord): string {
  const lines = [
    '## 🔒 Remediation Engine',
    '',
    statusLine(run),
    ...(run.findings.new.length > 0 ? ['', ...findingsTable(run), ...secretAdvice(run)] : []),
    ...remediationLink(run),
    ...dynamicLine(run),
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
        `| ${cell(a.id)}${a.note ? ` (${cell(a.status === 'completed' ? a.note : (a.note.split(':')[0] ?? ''))})` : ''} | ${code(a.version)} | ${a.status} | ${(a.durationMs / 1000).toFixed(1)} s |`,
      );
    }
  }
  lines.push(
    '',
    `<sub>Cost: ${actionsMinutes(run)} · ${run.cost.agentTokens.input + run.cost.agentTokens.output} model tokens (~$${run.cost.estimatedAgentCostUsd.toFixed(2)})</sub>`,
    '',
    footer(run),
  );
  return lines.join('\n');
}

const RESULT_CHECKS = ['V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'V7', 'V8', 'V9', 'V10'] as const;
const CHECK_NAME: Record<string, string> = {
  V1: 'Patch integrity',
  V2: 'Scope',
  V3: 'Syntax',
  V4: 'Parameterization equivalence',
  V5: 'Lockfile resolution',
  V6: 'Original finding gone',
  V7: 'No new findings',
  V8: 'Install and build',
  V9: 'Typecheck',
  V10: 'Tests',
};

function resultCell(v: VerificationResult | undefined): string {
  if (!v) return '—';
  return (v.status === 'Passed' && v.reasonCode === 'OK') || v.status === 'Not Applicable'
    ? v.status
    : `${v.status} (${code(v.reasonCode)})`;
}

/** What a remediation changes, in a few words. */
function targetText(r: Remediation): string {
  return r.plan.kind === 'dependency'
    ? `${r.plan.packageName}@${r.plan.to}`
    : `${r.plan.filePath}:${r.plan.callRange.line}`;
}

function changeLine(r: Remediation): string {
  const { plan } = r;
  if (plan.kind === 'dependency') {
    return `- \`fix(deps)\`: ${code(plan.packageName)} ${code(plan.from)} → ${code(plan.to)} (${plan.jump}, ${plan.direct ? 'direct' : 'transitive'}${plan.projectDir ? `, in ${code(plan.projectDir)}` : ''}${plan.updatedFor ? `, brings ${code(plan.updatedFor)} along` : ''})`;
  }
  const agent = r.agent;
  const by = agent
    ? ` — proposed by ${code(agent.model)} (${code(agent.promptTemplateVersion)}${
        agent.caseClass ? `, case class ${code(agent.caseClass)}` : ''
      })${escalationText(agent.escalations)}`
    : '';
  // The rationale is model output about untrusted code: shown only inside a code span.
  const why = agent?.rationale
    ? `\n  - Rationale given by the model: ${code(agent.rationale.slice(0, 300))}`
    : '';
  return `- \`fix(security)\`: parameterized the ${plan.driver} query at ${code(`${plan.filePath}:${plan.callRange.line}`)}${by}${why}`;
}

const ESCALATION_TEXT: Record<EscalationReason, string> = {
  refused: 'refused',
  'invalid-output': 'gave no valid answer',
  unavailable: 'was unavailable',
  'precheck-failed': 'proposed a change that failed the pre-check',
};

/** The models passed over before the one that proposed the fix (ADR-035). */
function escalationText(escalations: readonly Escalation[] | undefined): string {
  if (!escalations?.length) return '';
  return `, after ${escalations.map((e) => `${code(e.model)} ${ESCALATION_TEXT[e.reason]}`).join(' and ')}`;
}

function summaryText(run: RunRecord, fixes: readonly Remediation[], originalPr: number): string {
  const parts: string[] = [];
  const count = (kind: Remediation['plan']['kind']): number =>
    new Set(fixes.filter((r) => r.plan.kind === kind).flatMap((r) => r.findingIds)).size;
  const deps = count('dependency');
  const sqli = count('sqli');
  if (deps > 0) parts.push(`${deps} vulnerable ${deps === 1 ? 'dependency' : 'dependencies'}`);
  if (sqli > 0) parts.push(`${sqli} SQL injection${sqli === 1 ? '' : 's'}`);
  const checks = [
    ...new Set(
      fixes.flatMap((r) => r.verification.filter((v) => v.mandatory).map((v) => v.checkId)),
    ),
  ]
    .filter((id) => RESULT_CHECKS.indexOf(id) < RESULT_CHECKS.indexOf('V8'))
    .sort((a, b) => RESULT_CHECKS.indexOf(a) - RESULT_CHECKS.indexOf(b));
  return `Fixes ${parts.join(' and ')} introduced by #${originalPr}, with one commit per fix. Every fix passed its mandatory static verifications (${checks.join(', ')}) listed below. ${dynamicSentence(run)}`;
}

function verificationTable(run: RunRecord): string[] {
  const columns = run.remediations.filter((r) => r.status !== 'discarded');
  const projects = [...byProject(run)];
  const header = [
    'Check',
    ...columns.map((r) => code(targetText(r))),
    ...projects.map(([dir]) =>
      projects.length === 1 && dir === '' ? 'Combined' : `Combined: ${projectName(dir)}`,
    ),
  ];
  const lines = [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`];
  for (const id of RESULT_CHECKS) {
    const per = columns.map((r) => r.verification.find((v) => v.checkId === id));
    const combined = projects.map(([, checks]) => checks.find((v) => v.checkId === id));
    const cells = [...per, ...combined];
    if (cells.every((v) => v === undefined)) continue;
    lines.push(`| ${id} ${CHECK_NAME[id]} | ${cells.map(resultCell).join(' | ')} |`);
  }
  return lines;
}

function dynamicSentence(run: RunRecord): string {
  const projects = [...byProject(run)];
  const sentences = projects.map(([dir, checks]) => {
    const of =
      dir !== '' ? ` of ${code(dir)}` : projects.length > 1 ? ' of the repository root' : '';
    const passed = checks.filter((v) => v.status === 'Passed');
    return passed.length === 0
      ? `The engine could not confirm the build or the tests${of} (see limitations).`
      : `On the combined fixes${of}, ${passed.map((v) => `${v.checkId} ${CHECK_NAME[v.checkId]}`).join(', ')} passed.`;
  });
  return sentences.length === 0
    ? 'The engine could not confirm the build or the tests (see limitations).'
    : sentences.join(' ');
}

/** Body of the remediation pull request (docs §21.1), rendered only from the run record. */
export function renderPullRequestBody(record: RunRecord, originalPr: number): string {
  const fixes = record.remediations.filter(isVerified);
  // The checks of a project that lost all its fixes are not about this pull request.
  const projects = projectsOf(fixes);
  const run = {
    ...record,
    combinedVerification: record.combinedVerification.filter((v) =>
      projects.includes(v.projectDir ?? ''),
    ),
  };
  const findingIds = new Set(fixes.flatMap((r) => [...r.findingIds]));
  const byId = new Map(run.findings.new.map((f) => [f.id, f]));
  const link = run.run.url ? `[${run.run.id}](${run.run.url})` : run.run.id;
  const lines = [
    `## 🔒 Security remediation for #${originalPr}`,
    '',
    `**Analyzed revision:** ${code(run.pullRequest.headSha)}${run.pullRequest.mergeBaseSha ? ` (merge-base ${code(run.pullRequest.mergeBaseSha)})` : ''} · **Run:** ${link} · **Engine:** v${run.engine.version}`,
    '',
    '### Summary',
    summaryText(run, fixes, originalPr),
    '',
    '### Findings addressed',
    '| Finding | Category | Severity | Location | Source | Status |',
    '|---|---|---|---|---|---|',
  ];
  for (const id of [...findingIds].sort()) {
    const f = byId.get(id);
    if (!f) continue;
    lines.push(
      `| ${cell(f.title)} | ${cell(CATEGORY_LABEL[f.category] ?? f.category)} | ${SEVERITY_ICON[f.severity] ?? ''} ${f.severity} | ${locationText(f)} | ${sourceText(f)} | ✅ Verified |`,
    );
  }
  lines.push('', '### Changes');
  for (const r of fixes) lines.push(changeLine(r));
  lines.push('', '### Verification', ...verificationTable({ ...run, remediations: fixes }));
  if (run.dynamicVerification) {
    lines.push(
      '',
      `Install, build and tests ran with Node.js ${run.dynamicVerification.nodeVersion}.`,
    );
  }
  const pending = run.findings.new.filter((f) => !findingIds.has(f.id));
  if (pending.length > 0) {
    const decisions = new Map(run.decisions.map((d) => [d.findingId, d]));
    lines.push('', '### Pending findings (not remediated)', '| Finding | Reason |', '|---|---|');
    for (const f of pending.slice(0, MAX_ROWS)) {
      lines.push(
        `| ${cell(f.title)} ${locationText(f)} | ${decisionText(run, decisions.get(f.id))} |`,
      );
    }
  }
  lines.push(
    ...limitations(run),
    '',
    '### Traceability',
    `Run record: \`remediation-run.json\` (artifact of run ${link}). Every commit carries \`Remediation-*\` trailers (run, finding, analyzed revision, engine version).`,
    '',
    `<sub>Cost of this run: ${actionsMinutes(run)} · ${run.cost.agentTokens.input + run.cost.agentTokens.output} model tokens (~$${run.cost.estimatedAgentCostUsd.toFixed(2)})</sub>`,
    metadataBlock(run),
  );
  return lines.join('\n');
}
