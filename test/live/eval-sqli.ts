/**
 * Live test and model comparison (docs §15.4, §26.3): runs the SQL injection quality set against
 * real models and judges every answer with the product's own checks (V1–V4, V6, V7). It spends
 * money, so it never runs in CI: the acceptance repository starts it by hand.
 *
 *   ANTHROPIC_API_KEY=… MODELS=claude-opus-5-5,claude-haiku-5-5 node test/live/eval-sqli.ts OUT_DIR
 *
 * `CASE_SET=hard` runs the harder cases; `REPEATS` asks each one several times.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentError, AnthropicProvider } from '../../src/agents/index.ts';
import { OpengrepAnalyzer } from '../../src/analyzers/index.ts';
import { loadConfig } from '../../src/config/index.ts';
import type { SqliRemediation } from '../../src/domain/index.ts';
import {
  ProcessToolRunner,
  ToolInstaller,
  Workspace,
  currentPlatform,
  parseToolsLock,
} from '../../src/execution/index.ts';
import { applyProposal, assessSqli } from '../../src/remediation/index.ts';
import { sha256Hex } from '../../src/shared/index.ts';
import { verifySqli } from '../../src/verification/index.ts';
import { findingAt } from '../helpers/sqli.ts';
import { SQLI_CASES, sourceOf } from '../quality/sqli-cases.ts';
import type { SqliCase } from '../quality/sqli-cases.ts';
import { SQLI_HARD_CASES } from '../quality/sqli-hard-cases.ts';

const ENGINE = join(import.meta.dirname, '../..');
const OUT = process.argv[2] ?? join(tmpdir(), 're-eval');
const MODELS = (process.env['MODELS'] ?? 'claude-opus-5-5').split(',').map((m) => m.trim());
const MAX_USD = Number(process.env['MAX_USD'] ?? '2');
const CASES = (process.env['CASE_SET'] === 'hard' ? SQLI_HARD_CASES : SQLI_CASES).filter(
  (c) => c.expected !== 'abstained',
);
const REPEATS = Number(process.env['REPEATS'] ?? '1');
const apiKey = process.env['ANTHROPIC_API_KEY'];
if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set.');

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

interface CaseResult {
  id: string;
  expected: SqliCase['expected'];
  outcome: 'verified' | 'discarded' | 'declined' | 'refused' | 'invalid-output' | 'unavailable';
  detail: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  ms: number;
}

async function verify(c: SqliCase, answer: string): Promise<SqliRemediation> {
  const dir = mkdtempSync(join(tmpdir(), 're-case-'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=eval', '-c', 'user.email=eval@users.noreply.github.com', ...args],
      { cwd: dir, stdio: 'pipe' },
    );
  const source = sourceOf(c);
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
  const assessed = assessSqli(findingAt(c, source), source, 30);
  if (!('context' in assessed)) throw new Error(`${c.id}: ${assessed.facts.code}`);
  const { plan } = assessed.facts;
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

async function runCase(model: string, c: SqliCase, run: number): Promise<CaseResult> {
  const source = sourceOf(c);
  const assessed = assessSqli(findingAt(c, source), source, 30);
  if (!('context' in assessed)) throw new Error(`${c.id}: ${assessed.facts.code}`);
  let response = 0;
  const recording = (async (url: string | URL, init?: RequestInit) => {
    const res = await fetch(url, init);
    // Response bodies only: request headers carry the key and are never written.
    writeFileSync(
      join(OUT, 'responses', `${model}--${c.id}--${run}-${++response}.json`),
      await res.clone().text(),
    );
    return res;
  }) as typeof fetch;
  const provider = new AnthropicProvider({
    apiKey: apiKey as string,
    model,
    effort: config.agent.effort,
    fetchImpl: recording,
  });
  const started = Date.now();
  const base = { id: c.id, expected: c.expected, detail: '' };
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
  try {
    const proposal = await provider.proposeRemediation(assessed.context.request, {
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
    if (!(e instanceof AgentError)) throw e;
    return { ...base, ...measured(e.usage), outcome: e.failure, detail: e.message };
  }
}

mkdirSync(join(OUT, 'responses'), { recursive: true });
const report: { model: string; results: CaseResult[] }[] = [];
let spent = 0;
for (const model of MODELS) {
  const results: CaseResult[] = [];
  report.push({ model, results });
  for (const [run, c] of Array.from({ length: REPEATS }, (_, i) => i + 1).flatMap((i) =>
    CASES.map((c) => [i, c] as const),
  )) {
    if (spent >= MAX_USD) break;
    const r = await runCase(model, c, run);
    results.push(r);
    spent += r.costUsd;
    console.log(`${model} ${c.id}: ${r.outcome} ${r.detail} ($${r.costUsd.toFixed(4)})`);
  }
}

const proposable = CASES.filter((c) => c.expected === 'proposed').length * REPEATS;
const rows = report.map(({ model, results }) => {
  const count = (p: (r: CaseResult) => boolean) => results.filter(p).length;
  const cost = results.reduce((s, r) => s + r.costUsd, 0);
  const good = count((r) => r.expected === 'proposed' && r.outcome === 'verified');
  const verified = count((r) => r.outcome === 'verified');
  return {
    model,
    cases: results.length,
    verifiedOfProposable: `${good}/${proposable}`,
    declinedAsExpected: `${count((r) => r.expected === 'declined' && r.outcome === 'declined')}/${CASES.length * REPEATS - proposable}`,
    verifiedButShouldDecline: count((r) => r.expected === 'declined' && r.outcome === 'verified'),
    discarded: count((r) => r.outcome === 'discarded'),
    errors: count((r) => ['refused', 'invalid-output', 'unavailable'].includes(r.outcome)),
    inputTokens: results.reduce((s, r) => s + r.inputTokens, 0),
    outputTokens: results.reduce((s, r) => s + r.outputTokens, 0),
    costUsd: Number(cost.toFixed(5)),
    costPerVerifiedUsd: verified > 0 ? Number((cost / verified).toFixed(5)) : null,
    medianSeconds: Number(
      (
        (results.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(results.length / 2)] ?? 0) / 1000
      ).toFixed(1),
    ),
  };
});
const table = [
  `Cases: ${CASES.length} × ${REPEATS} · effort: ${config.agent.effort} · total spent: $${spent.toFixed(4)}`,
  '',
  '| Model | Cases | Verified | Declined as expected | Verified, should decline | Discarded | Errors | Tokens in/out | Cost | Cost per verified | Median s |',
  '|---|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map(
    (r) =>
      `| ${r.model} | ${r.cases} | ${r.verifiedOfProposable} | ${r.declinedAsExpected} | ${r.verifiedButShouldDecline} | ${r.discarded} | ${r.errors} | ${r.inputTokens}/${r.outputTokens} | $${r.costUsd} | ${r.costPerVerifiedUsd === null ? '—' : `$${r.costPerVerifiedUsd}`} | ${r.medianSeconds} |`,
  ),
].join('\n');
writeFileSync(
  join(OUT, 'report.json'),
  `${JSON.stringify({ effort: config.agent.effort, spentUsd: spent, rows, report }, null, 2)}\n`,
);
console.log(`\n${table}`);
if (process.env['GITHUB_STEP_SUMMARY']) {
  appendFileSync(process.env['GITHUB_STEP_SUMMARY'], `${table}\n`);
}
