/**
 * Live test of the provider's failures against the real API: a rejected key, an unknown model and
 * an answer cut at the token limit. Like the model evaluation, it only runs by hand in the
 * acceptance repository (docs/adr/ADR-024).
 *
 *   ANTHROPIC_API_KEY=… node test/live/provider-errors.ts
 */
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { AgentError, AnthropicProvider } from '../../src/agents/index.ts';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import { assessSqli } from '../../src/remediation/index.ts';
import { findingAt } from '../helpers/sqli.ts';
import { SQLI_CASES, sourceOf } from '../quality/sqli-cases.ts';
import type { SqliCase } from '../quality/sqli-cases.ts';

const apiKey = process.env['ANTHROPIC_API_KEY'];
if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set.');

const c = SQLI_CASES[0] as SqliCase;
const assessed = assessSqli(findingAt(c, sourceOf(c)), sourceOf(c), 30);
if (!('context' in assessed)) throw new Error('The case does not pass the pre-checks.');
const { request } = assessed.context;
const { model, effort } = DEFAULT_CONFIG.agent;

async function failure(
  options: { apiKey: string; model: string },
  maxOutputTokens: number,
): Promise<{ error: AgentError; requests: number }> {
  let requests = 0;
  const counting = ((...args: Parameters<typeof fetch>) => {
    requests++;
    return fetch(...args);
  }) as typeof fetch;
  const provider = new AnthropicProvider({ ...options, effort, fetchImpl: counting });
  const error = await provider
    .proposeRemediation(request, { timeoutMs: 60_000, maxOutputTokens })
    .then(
      () => undefined,
      (e: unknown) => e,
    );
  assert(error instanceof AgentError, 'the request must fail with an AgentError');
  return { error, requests };
}

const rows: string[] = [];
const report = (name: string, { error, requests }: { error: AgentError; requests: number }) =>
  rows.push(
    `| ${name} | ${error.failure} | ${error.message} | ${requests} | $${(error.usage?.estimatedCostUsd ?? 0).toFixed(5)} |`,
  );

const rejected = await failure({ apiKey: 'not-a-valid-key', model }, 8000);
assert.equal(rejected.error.failure, 'unavailable');
assert.equal(rejected.error.message, 'The provider rejected the API key (HTTP 401).');
assert.equal(rejected.requests, 1, 'a rejected key is not retried');
report('Rejected key', rejected);

const unknown = await failure({ apiKey, model: 'claude-model-that-does-not-exist' }, 8000);
assert.equal(unknown.error.failure, 'unavailable');
assert.match(unknown.error.message, /HTTP 404/);
report('Unknown model', unknown);

const cut = await failure({ apiKey, model }, 16);
assert.equal(cut.error.failure, 'invalid-output');
assert.equal(cut.error.message, 'The response was cut at the token limit.');
assert.equal(cut.requests, 1, 'a cut answer is not paid for twice');
assert((cut.error.usage?.outputTokens ?? 0) > 0, 'what was billed is counted');
report('Cut at 16 tokens', cut);

const table = [
  '| Case | Failure | Message | Requests | Cost |',
  '|---|---|---|---|---|',
  ...rows,
].join('\n');
console.log(table);
if (process.env['GITHUB_STEP_SUMMARY']) {
  appendFileSync(process.env['GITHUB_STEP_SUMMARY'], `${table}\n`);
}
