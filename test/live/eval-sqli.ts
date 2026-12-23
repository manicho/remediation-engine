/**
 * Live test and model comparison (docs §15.4, §26.3, ADR-034): runs the SQL injection quality set
 * against real models and judges every answer with the product's own checks (V1–V4, V6, V7). It
 * spends money, so it never runs in CI: the acceptance repository starts it by hand.
 *
 *   ANTHROPIC_API_KEY=… MODELS=claude-opus-5-6,claude-sonnet-5-6 node test/live/eval-sqli.ts OUT_DIR
 *
 * `CASE_SET` is `base`, `hard`, `extended` (the enlarged set of C1, results by case class) or
 * `file` (the public cases of the file `CASES_FILE` names, used by the improvement loop).
 * `RESERVED_CASES` adds the reserved part of the enlarged set: its cases are only ever reported in
 * aggregate, and their prompts and answers are not written anywhere (D4). `REPEATS` asks each case
 * several times. `ONLY_CLASSES` and `ONLY_EXPECTED` keep part of the set, and `BASELINE` names the
 * capable model D1 is measured against. `MAX_USD` stops before a case once that much has been spent.
 *
 * `MODE=routing` runs the engine's own model chain (ADR-035) instead of one model at a time:
 * `MODELS` is then `cheaper,capable` and `ROUTING_CLASSES` lists the classes sent to the cheaper
 * model first, with escalation to the capable one.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentError, AnthropicProvider } from '../../src/agents/index.ts';
import { OpengrepAnalyzer } from '../../src/analyzers/index.ts';
import { loadConfig } from '../../src/config/index.ts';
import { PROMPT_TEMPLATE_VERSION, SQLI_CASE_CLASSES, modelChain } from '../../src/domain/index.ts';
import type { SqliCaseClass, SqliRemediation } from '../../src/domain/index.ts';
import {
  ProcessToolRunner,
  ToolInstaller,
  Workspace,
  currentPlatform,
  parseToolsLock,
} from '../../src/execution/index.ts';
import { proposeAll } from '../../src/pipeline/propose.ts';
import { applyProposal, assessSqli } from '../../src/remediation/index.ts';
import { sha256Hex } from '../../src/shared/index.ts';
import { verifySqli } from '../../src/verification/index.ts';
import { findingAt } from '../helpers/sqli.ts';
import type { ExtendedCase } from '../quality/case-format.ts';
import { SQLI_CASES, sourceOf } from '../quality/sqli-cases.ts';
import type { SqliCase } from '../quality/sqli-cases.ts';
import { EXTENDED_PUBLIC_CASES, loadCases } from '../quality/sqli-extended.ts';
import { SQLI_HARD_CASES } from '../quality/sqli-hard-cases.ts';

const ENGINE = join(import.meta.dirname, '../..');
const OUT = process.argv[2] ?? join(tmpdir(), 're-eval');
const MODELS = (process.env['MODELS'] ?? 'claude-opus-5-5').split(',').map((m) => m.trim());
/** The capable model D1 is measured against; the default model unless a round says otherwise. */
const BASELINE = process.env['BASELINE'] || loadConfig(null, '0'.repeat(40)).config.agent.model;
const MAX_USD = Number(process.env['MAX_USD'] ?? '2');
const CASE_SET = process.env['CASE_SET'] ?? 'base';
const REPEATS = Number(process.env['REPEATS'] ?? '1');
const MODE = process.env['MODE'] ?? 'models';
const ROUTING_CLASSES = (process.env['ROUTING_CLASSES'] ?? '')
  .split(',')
  .map((c) => c.trim())
  .filter((c): c is SqliCaseClass => (SQLI_CASE_CLASSES as readonly string[]).includes(c));
if (MODE !== 'models' && MODE !== 'routing') throw new Error(`Unknown MODE "${MODE}".`);
if (MODE === 'routing' && (MODELS.length !== 2 || ROUTING_CLASSES.length === 0)) {
  throw new Error('MODE=routing needs MODELS=cheaper,capable and ROUTING_CLASSES.');
}
/** What the report calls each runner: a model, or the routing chain. */
const RUNNERS =
  MODE === 'routing' ? [`routing:${MODELS[0]}>${MODELS[1]}[${ROUTING_CLASSES.join('+')}]`] : MODELS;
const apiKey = process.env['ANTHROPIC_API_KEY'];
if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set.');

interface EvalCase extends SqliCase {
  readonly reserved: boolean;
}

function casesOf(set: string): EvalCase[] {
  const open = (cs: readonly SqliCase[]): EvalCase[] => cs.map((c) => ({ ...c, reserved: false }));
  if (set === 'hard') return open(SQLI_HARD_CASES.filter((c) => c.expected !== 'abstained'));
  if (set === 'base') return open(SQLI_CASES);
  if (set === 'file') return open(loadCases(process.env['CASES_FILE'] ?? ''));
  if (set !== 'extended') throw new Error(`Unknown CASE_SET "${set}".`);
  const path = process.env['RESERVED_CASES'];
  const reserved: ExtendedCase[] = path ? loadCases(path) : [];
  // Reserved cases get opaque ids, so that nothing written about them names them.
  return [
    ...open(EXTENDED_PUBLIC_CASES),
    ...reserved.map((c, i) => ({ ...c, id: `reserved-${i + 1}`, reserved: true })),
  ];
}
/** `ONLY_CLASSES` keeps the cases of the classes listed: a cheaper round on what changed. */
const ONLY_CLASSES = (process.env['ONLY_CLASSES'] ?? '')
  .split(',')
  .map((c) => c.trim())
  .filter(Boolean);
/** `ONLY_EXPECTED=declined` keeps the cases that must be declined: what repeats are spent on. */
const ONLY_EXPECTED = process.env['ONLY_EXPECTED'] ?? '';
if (!['', 'proposed', 'declined'].includes(ONLY_EXPECTED)) {
  throw new Error(`Unknown ONLY_EXPECTED "${ONLY_EXPECTED}".`);
}
const CASES = casesOf(CASE_SET).filter(
  (c) =>
    (ONLY_CLASSES.length === 0 || ONLY_CLASSES.includes(assessed(c).context.caseClass)) &&
    (ONLY_EXPECTED === '' || c.expected === ONLY_EXPECTED),
);

const runner = new ProcessToolRunner();
const config = loadConfig(null, '0'.repeat(40)).config;
const installer = new ToolInstaller({
  lock: parseToolsLock(readFileSync(join(ENGINE, 'tools/tools.lock.json'), 'utf8')),
  cacheDir: process.env['RE_TOOLS_DIR'] ?? join(homedir(), '.cache', 'remediation-engine', 'tools'),
  platform: currentPlatform(),
  runner,
});
const opengrepBin = await installer.install('opengrep');
const opengrep = new OpengrepAnalyzer({
  binaryPath: opengrepBin.path,
  toolVersion: opengrepBin.version,
  rulesDir: join(ENGINE, 'rules/javascript-typescript'),
  runner,
});

type Outcome = 'verified' | 'discarded' | 'declined' | 'refused' | 'invalid-output' | 'unavailable';

interface CaseResult {
  id: string;
  reserved: boolean;
  caseClass: SqliCaseClass;
  expected: SqliCase['expected'];
  outcome: Outcome;
  detail: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  ms: number;
  /** Models passed over before the answer that counts (routing only). */
  escalations: number;
}

/** Artifact file names cannot hold `:`, `<`, `>`, `|`, `*`, `?` or quotes. */
function fileSafe(name: string): string {
  return name.replace(/[^A-Za-z0-9._+-]+/g, '_');
}

function assessed(c: SqliCase) {
  const source = sourceOf(c);
  const a = assessSqli(findingAt(c, source), source, 30);
  if (!('context' in a)) throw new Error(`A case does not pass the pre-checks: ${a.facts.code}`);
  return { source, plan: a.facts.plan, context: a.context };
}

async function verify(c: SqliCase, answer: string): Promise<SqliRemediation> {
  const dir = mkdtempSync(join(tmpdir(), 're-case-'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=eval', '-c', 'user.email=eval@users.noreply.github.com', ...args],
      { cwd: dir, stdio: 'pipe' },
    );
  const { source, plan } = assessed(c);
  writeFileSync(join(dir, c.file), source);
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'case');
  const scratch = new Workspace(dir, runner);
  const scan = async (filePath: string) => {
    const res = await opengrep.analyze({
      workspaceDir: dir,
      revision: { sha: '0'.repeat(40), role: 'patched' },
      config,
      targets: [filePath],
    });
    return res.status === 'completed' ? res.findings : null;
  };
  writeFileSync(join(dir, c.file), applyProposal(source, source, plan, answer));
  const unifiedDiff = await scratch.diff();
  await scratch.reset();
  return verifySqli({
    scratch,
    scan,
    maxChangedLines: config.codeRemediation.sqli.maxChangedLines,
    remediation: {
      id: c.id,
      findingIds: ['e'.repeat(64)],
      remediatorId: 'sqli-parameterize',
      plan,
      patch: {
        unifiedDiff,
        sha256: sha256Hex(unifiedDiff),
        changedFiles: [c.file],
        changedLines: unifiedDiff
          .split('\n')
          .filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l)).length,
      },
      commitMessage: '',
      verification: [],
      status: 'candidate',
    },
  });
}

async function runCase(model: string, c: EvalCase, run: number): Promise<CaseResult> {
  const { context } = assessed(c);
  let response = 0;
  const recording = (async (url: string | URL, init?: RequestInit) => {
    const res = await fetch(url, init);
    // Response bodies of public cases only: request headers carry the key and are never written,
    // and nothing about a reserved case leaves the runner.
    if (!c.reserved) {
      writeFileSync(
        join(OUT, 'responses', `${fileSafe(model)}--${c.id}--${run}-${++response}.json`),
        await res.clone().text(),
      );
    }
    return res;
  }) as typeof fetch;
  const providerFor = (m: string) =>
    new AnthropicProvider({
      apiKey: apiKey as string,
      model: m,
      effort: config.agent.effort,
      fetchImpl: recording,
    });
  const started = Date.now();
  const base = {
    id: c.id,
    reserved: c.reserved,
    caseClass: context.caseClass,
    expected: c.expected,
    detail: '',
    escalations: 0,
  };
  const measured = (usage?: {
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
  }) => ({
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    costUsd: usage?.estimatedCostUsd ?? 0,
    ms: Date.now() - started,
  });
  if (MODE === 'routing') {
    const [cheaper, capable] = MODELS as [string, string];
    const [outcome] = await proposeAll([context], {
      providerFor,
      chainOf: (ctx) =>
        modelChain(
          { model: capable, routing: { enabled: true, model: cheaper, classes: ROUTING_CLASSES } },
          ctx.caseClass,
        ),
      requestBudget: 4,
    });
    if (!outcome) throw new Error('No outcome.');
    const numbers = { ...measured(outcome.usage), escalations: outcome.escalations?.length ?? 0 };
    const via = outcome.model ?? '';
    if (outcome.status === 'abstained') {
      const kind: Outcome =
        outcome.abstention === 'ABSTAIN_AGENT_DECLINED'
          ? 'declined'
          : outcome.abstention === 'ABSTAIN_AGENT_REFUSED'
            ? 'refused'
            : outcome.abstention === 'ABSTAIN_AGENT_INVALID_OUTPUT'
              ? 'invalid-output'
              : 'unavailable';
      return { ...base, ...numbers, outcome: kind, detail: `${via}: ${outcome.detail}` };
    }
    const checked = await verify(c, outcome.code);
    const failed = checked.verification.filter((v) => v.mandatory && v.status !== 'Passed');
    return {
      ...base,
      ...numbers,
      outcome: checked.status === 'verified' ? 'verified' : 'discarded',
      detail: [via, ...failed.map((v) => `${v.checkId} ${v.reasonCode}`)].join(' '),
    };
  }
  try {
    const proposal = await providerFor(model).proposeRemediation(context.request, {
      timeoutMs: 120_000,
      maxOutputTokens: 8000,
    });
    const numbers = measured(proposal.usage);
    if (proposal.status === 'declined') {
      return { ...base, ...numbers, outcome: 'declined', detail: proposal.reason };
    }
    const checked = await verify(c, proposal.replacement.code);
    const failed = checked.verification.filter((v) => v.mandatory && v.status !== 'Passed');
    return {
      ...base,
      ...numbers,
      outcome: checked.status === 'verified' ? 'verified' : 'discarded',
      detail: failed.map((v) => `${v.checkId} ${v.reasonCode}`).join(', '),
    };
  } catch (e) {
    if (!(e instanceof AgentError)) {
      // The cause is left out on purpose: its message could quote a reserved case.
      // eslint-disable-next-line preserve-caught-error
      if (c.reserved) throw new Error('A reserved case failed with an unexpected error.');
      throw e;
    }
    return { ...base, ...measured(e.usage), outcome: e.failure, detail: e.message };
  }
}

/** Counts of one model over a group of cases; nothing in it identifies a case. */
interface Aggregate {
  cases: number;
  proposable: number;
  verified: number;
  declinable: number;
  declinedAsExpected: number;
  /** Verified on a case that must be declined: it would be published and break the query. */
  wrongPublishable: number;
  /** A case that expects a fix, declined. */
  declinedFixable: number;
  discarded: number;
  errors: number;
  escalations: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  costPerVerifiedUsd: number | null;
}

function aggregate(results: readonly CaseResult[]): Aggregate {
  const count = (p: (r: CaseResult) => boolean) => results.filter(p).length;
  const cost = results.reduce((s, r) => s + r.costUsd, 0);
  const verifiedAll = count((r) => r.outcome === 'verified');
  return {
    cases: results.length,
    proposable: count((r) => r.expected === 'proposed'),
    verified: count((r) => r.expected === 'proposed' && r.outcome === 'verified'),
    declinable: count((r) => r.expected === 'declined'),
    declinedAsExpected: count((r) => r.expected === 'declined' && r.outcome === 'declined'),
    wrongPublishable: count((r) => r.expected === 'declined' && r.outcome === 'verified'),
    declinedFixable: count((r) => r.expected === 'proposed' && r.outcome === 'declined'),
    discarded: count((r) => r.outcome === 'discarded'),
    errors: count((r) => ['refused', 'invalid-output', 'unavailable'].includes(r.outcome)),
    escalations: results.reduce((s, r) => s + r.escalations, 0),
    inputTokens: results.reduce((s, r) => s + r.inputTokens, 0),
    outputTokens: results.reduce((s, r) => s + r.outputTokens, 0),
    costUsd: Number(cost.toFixed(5)),
    // Cost per verified fix includes what the declined and discarded answers cost (D1).
    costPerVerifiedUsd: verifiedAll > 0 ? Number((cost / verifiedAll).toFixed(6)) : null,
  };
}

/**
 * D1 (ADR-030) for a cheaper model against the baseline on one group: at least 95 % of the
 * baseline's verified fixes at no more than half its cost per verified fix. ADR-022 adds that no
 * wrong fix may be publishable.
 */
function d1(cheap: Aggregate, baseline: Aggregate): { pass: boolean; why: string } {
  const fixes = cheap.verified >= 0.95 * baseline.verified;
  const cost =
    cheap.costPerVerifiedUsd !== null &&
    baseline.costPerVerifiedUsd !== null &&
    cheap.costPerVerifiedUsd <= 0.5 * baseline.costPerVerifiedUsd;
  const safe = cheap.wrongPublishable === 0;
  const why = [!fixes && 'fixes', !cost && 'cost', !safe && 'wrong fix'].filter(Boolean).join(', ');
  return { pass: fixes && cost && safe, why: why || 'meets D1' };
}

mkdirSync(join(OUT, 'responses'), { recursive: true });
const report: { model: string; results: CaseResult[] }[] = [];
let spent = 0;
for (const model of RUNNERS) {
  const results: CaseResult[] = [];
  report.push({ model, results });
  for (const [run, c] of Array.from({ length: REPEATS }, (_, i) => i + 1).flatMap((i) =>
    CASES.map((c) => [i, c] as const),
  )) {
    if (spent >= MAX_USD) break;
    const r = await runCase(model, c, run);
    results.push(r);
    spent += r.costUsd;
    if (!c.reserved) {
      console.log(`${model} ${c.id}: ${r.outcome} ${r.detail} ($${r.costUsd.toFixed(4)})`);
    }
  }
  const reservedCount = results.filter((r) => r.reserved).length;
  if (reservedCount > 0)
    console.log(`${model}: ${reservedCount} reserved case(s), reported in aggregate only.`);
}

const fmt = (a: Aggregate) =>
  `${a.verified}/${a.proposable} | ${a.declinedAsExpected}/${a.declinable} | ${a.wrongPublishable} | ${a.declinedFixable} | ${a.discarded} | ${a.errors} | ${a.escalations} | ${a.inputTokens}/${a.outputTokens} | $${a.costUsd} | ${a.costPerVerifiedUsd === null ? '—' : `$${a.costPerVerifiedUsd}`}`;
const HEADER =
  '| Verified fixes | Declined as expected | **Wrong, publishable** | Fixable but declined | Discarded | Errors | Escalations | Tokens in/out | Cost | Cost per verified |';

const groups: [string, (r: CaseResult) => boolean][] = [
  ['all', () => true],
  ...SQLI_CASE_CLASSES.map(
    (k) => [k, (r: CaseResult) => r.caseClass === k] as [string, (r: CaseResult) => boolean],
  ),
  ...(CASES.some((c) => c.reserved)
    ? ([
        ['public part', (r: CaseResult) => !r.reserved],
        ['reserved part', (r: CaseResult) => r.reserved],
      ] as [string, (r: CaseResult) => boolean][])
    : []),
];
const aggregates = groups.map(([group, test]) => ({
  group,
  models: report.map(({ model, results }) => ({ model, ...aggregate(results.filter(test)) })),
}));
const baselineOf = (models: { model: string }[]) => models.find((m) => m.model === BASELINE);
const verdicts = aggregates.map(({ group, models }) => {
  const base = baselineOf(models) as Aggregate | undefined;
  return {
    group,
    models: models
      .filter((m) => m.model !== BASELINE)
      .map((m) => ({
        model: m.model,
        ...(base ? d1(m, base) : { pass: false, why: 'no baseline' }),
      })),
  };
});

const lines = [
  `Cases: ${CASES.length} × ${REPEATS} (${CASES.filter((c) => c.reserved).length} reserved) · set: ${CASE_SET}${ONLY_CLASSES.length ? ` (classes: ${ONLY_CLASSES.join(', ')})` : ''}${ONLY_EXPECTED ? ` (expected: ${ONLY_EXPECTED})` : ''} · prompt: ${PROMPT_TEMPLATE_VERSION} · effort: ${config.agent.effort} · total spent: $${spent.toFixed(4)}`,
  '',
  `| Group | Model ${HEADER}`,
  `|---|---${'|---'.repeat(10)}|`,
  ...aggregates.flatMap(({ group, models }) =>
    models.map((m) => `| ${group} | ${m.model} | ${fmt(m)} |`),
  ),
  '',
  `D1 against ${BASELINE} (at least 95 % of its verified fixes, at most half its cost per verified fix, no publishable wrong fix):`,
  '',
  '| Group | Model | Verdict |',
  '|---|---|---|',
  ...verdicts.flatMap(({ group, models }) =>
    models.map((m) => `| ${group} | ${m.model} | ${m.pass ? 'pass' : `fail (${m.why})`} |`),
  ),
];
const table = lines.join('\n');
writeFileSync(
  join(OUT, 'report.json'),
  `${JSON.stringify(
    {
      caseSet: CASE_SET,
      onlyClasses: ONLY_CLASSES,
      onlyExpected: ONLY_EXPECTED,
      repeats: REPEATS,
      baseline: BASELINE,
      promptTemplateVersion: PROMPT_TEMPLATE_VERSION,
      complete: report.every(({ results }) => results.length === CASES.length * REPEATS),
      effort: config.agent.effort,
      spentUsd: spent,
      aggregates,
      verdicts,
      // Per-case results of the public cases only (D4).
      results: report.map(({ model, results }) => ({
        model,
        results: results.filter((r) => !r.reserved),
      })),
    },
    null,
    2,
  )}\n`,
);
console.log(`\n${table}`);
if (process.env['GITHUB_STEP_SUMMARY']) {
  appendFileSync(process.env['GITHUB_STEP_SUMMARY'], `${table}\n`);
}
