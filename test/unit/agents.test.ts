import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentError, AnthropicProvider } from '../../src/agents/index.ts';
import type { RemediationRequest } from '../../src/domain/index.ts';
import { priceUsage } from '../../src/domain/index.ts';
import { FAKE_TOKEN } from '../helpers/records.ts';

/** Contract tests of the Anthropic adapter: the real SDK over recorded HTTP responses. */
const recorded = (name: string): string =>
  readFileSync(join(import.meta.dirname, `../fixtures/agent-responses/${name}.json`), 'utf8');

const request: RemediationRequest = {
  findingId: 'e'.repeat(64),
  ruleId: 're.sqli.pg.template-literal',
  patternId: 'sqli.pg.template-literal',
  promptTemplateVersion: 'sqli-parameterize@3',
  driver: 'pg',
  method: 'query',
  language: 'javascript',
  filePath: 'src/users.js',
  line: 2,
  call: 'db.query(`SELECT * FROM users WHERE id = ${id}`)',
  region: {
    startLine: 1,
    endLine: 3,
    code: 'async function byId(id) {\n  return db.query(`SELECT * FROM users WHERE id = ${id}`);\n}',
  },
  fileContext: { imports: ["const { Pool } = require('pg');"] },
  constraints: { maxChangedLines: 30, allowNewImports: false, allowSignatureChange: false },
};

interface Sent {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function provider(responses: (string | number)[], model = 'claude-opus-5-5', errorMessage = 'x') {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    sent.push({
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    const next = responses.shift() ?? 500;
    return typeof next === 'number'
      ? new Response(
          JSON.stringify({ type: 'error', error: { type: 'api_error', message: errorMessage } }),
          {
            status: next,
            headers: { 'content-type': 'application/json' },
          },
        )
      : new Response(recorded(next), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const agent = new AnthropicProvider({
    apiKey: FAKE_TOKEN,
    model,
    effort: 'low',
    fetchImpl,
    maxRetries: 0,
  });
  const propose = () =>
    agent.proposeRemediation(request, { timeoutMs: 1000, maxOutputTokens: 8000 });
  return { sent, propose };
}

const failureOf = async (p: Promise<unknown>): Promise<AgentError> => {
  const e = await p.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(e).toBeInstanceOf(AgentError);
  return e as AgentError;
};

describe('AnthropicProvider', () => {
  it('asks for structured output, low effort and default fallbacks, without tools', async () => {
    const { sent, propose } = provider(['proposed']);
    await propose();
    const [call] = sent;
    expect(call?.url).toContain('https://api.anthropic.com/v1/messages');
    expect(call?.headers.get('anthropic-beta')).toBe('server-side-fallback-2026-07-01');
    expect(call?.body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 8000,
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema' } },
    });
    for (const absent of ['tools', 'temperature', 'thinking']) {
      expect(call?.body).not.toHaveProperty(absent);
    }
    const messages = call?.body['messages'] as { role: string; content: string }[];
    expect(messages.map((m) => m.role)).toEqual(['user']);
    expect(messages[0]?.content).toContain(request.region.code);
    // The flagged call is quoted on its own (ADR-034), so a sibling query cannot be taken for it.
    expect(messages[0]?.content).toContain(`<call line="2">\n${request.call}\n</call>`);
    expect(messages[0]?.content).not.toContain(request.filePath);
  });

  it.each(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-sonnet-5-5'])(
    'opts %s into the default server-side fallbacks',
    async (model) => {
      const { sent, propose } = provider(['proposed'], model);
      await propose();
      expect(sent[0]?.body).toMatchObject({ model, fallbacks: 'default' });
      expect(sent[0]?.headers.get('anthropic-beta')).toBe('server-side-fallback-2026-07-01');
    },
  );

  it('sends no fallback parameter to a model that has none', async () => {
    const { sent, propose } = provider(['proposed'], 'claude-haiku-5-5');
    await propose();
    expect(sent[0]?.body).not.toHaveProperty('fallbacks');
    expect(sent[0]?.headers.get('anthropic-beta')).toBeNull();
  });

  it.each([
    ['recorded-opus-proposed', 'claude-opus-5-5', 'proposed', 1069, 114, 0.006556],
    ['recorded-opus-declined', 'claude-opus-5-5', 'declined', 1094, 183, 0.008036],
    ['recorded-haiku-proposed', 'claude-haiku-5-5', 'proposed', 1060, 126, 0.000169],
  ])(
    'reads a real response: %s',
    async (name, model, status, inputTokens, outputTokens, costUsd) => {
      const out = await provider([name], model).propose();
      expect(out).toMatchObject({ status, model, usage: { inputTokens, outputTokens } });
      expect(out.usage.estimatedCostUsd).toBeCloseTo(costUsd, 6);
    },
  );

  it('returns the proposal for the requested region, with its cost', async () => {
    const out = await provider(['proposed']).propose();
    expect(out).toMatchObject({
      status: 'proposed',
      model: 'claude-opus-5-5',
      replacement: { startLine: 1, endLine: 3 },
      usage: { inputTokens: 900, outputTokens: 300 },
    });
    expect(out.usage.estimatedCostUsd).toBeCloseTo((900 * 4 + 300 * 20) / 1e6, 10);
  });

  it('returns a refusal to fix as declined, whatever the capitalization', async () => {
    const out = await provider(['declined']).propose();
    expect(out).toMatchObject({ status: 'declined', reason: 'The value is a column name.' });
  });

  it('counts every billed attempt when a fallback model served the answer', async () => {
    const out = await provider(['fallback']).propose();
    expect(out.model).toBe('claude-opus-4-8');
    expect(out.usage.inputTokens).toBe(1800);
    expect(out.usage.estimatedCostUsd).toBeGreaterThan(
      priceUsage('claude-opus-5-5', { inputTokens: 900, outputTokens: 300 }).estimatedCostUsd,
    );
  });

  it('reports a refusal without retrying', async () => {
    const { sent, propose } = provider(['refusal']);
    expect((await failureOf(propose())).failure).toBe('refused');
    expect(sent).toHaveLength(1);
  });

  it('does not pay twice for an answer cut at the token limit', async () => {
    const { sent, propose } = provider(['max-tokens']);
    const error = await failureOf(propose());
    expect(error).toMatchObject({ failure: 'invalid-output', model: 'claude-opus-5-5' });
    expect(error.message).toBe('The response was cut at the token limit.');
    expect(sent).toHaveLength(1);
    expect(error.usage?.inputTokens).toBe(900);
  });

  it('retries once after an answer that is not JSON, then gives up', async () => {
    const { sent, propose } = provider(['not-json', 'not-json']);
    const error = await failureOf(propose());
    expect(error.failure).toBe('invalid-output');
    expect(sent).toHaveLength(2);
    expect(error.requests).toBe(2);
    expect(error.usage?.inputTokens).toBe(1800);
  });

  it('discards an answer whose schema could not be enforced and asks once more (Claude 5.6)', async () => {
    // The text parses as a valid proposal on purpose: the stop reason alone must reject it.
    const first = provider(['schema-enforcement-failed', 'proposed'], 'claude-opus-5-6');
    expect((await first.propose()).requests).toBe(2);
    const twice = provider(
      ['schema-enforcement-failed', 'schema-enforcement-failed'],
      'claude-opus-5-6',
    );
    const error = await failureOf(twice.propose());
    expect(error.failure).toBe('invalid-output');
    expect(error.message).toContain('schema_enforcement_failed');
    expect(twice.sent).toHaveLength(2);
  });

  it('accepts the retry when it is valid', async () => {
    const out = await provider(['not-json', 'proposed']).propose();
    expect(out.status).toBe('proposed');
    expect(out.requests).toBe(2);
    expect(out.usage.inputTokens).toBe(1800);
  });

  it.each([401, 429, 529])('reports HTTP %i as unavailable, without the key', async (status) => {
    const error = await failureOf(provider([status]).propose());
    expect(error.failure).toBe('unavailable');
    expect(error.message).toContain(String(status));
    expect(error.model).toBe('claude-opus-5-5');
    expect(error.message).not.toContain(FAKE_TOKEN);
    // Only a rejected key stops the routing chain (ADR-035).
    expect(error.keyRejected).toBe(status === 401);
  });
});

describe('a model that needs data retention (ADR-038)', () => {
  it('says how to go on when the API answers 400', async () => {
    const error = await failureOf(provider([400], 'claude-opus-5-6').propose());
    expect(error.failure).toBe('unavailable');
    expect(error.message).toContain('zero data retention');
    expect(error.message).toContain('set agent.model to claude-opus-5-5');
    expect(error.keyRejected).toBe(false);
  });

  it.each([
    [400, 'claude-opus-5-5'],
    [400, 'claude-sonnet-5-6'],
    [529, 'claude-opus-5-6'],
  ])('does not blame the retention for HTTP %i of %s', async (status, model) => {
    const error = await failureOf(provider([status], model).propose());
    expect(error.message).toBe(`The provider answered HTTP ${status}.`);
  });
});

describe('an account that cannot spend more (ADR-041)', () => {
  it.each([
    // As the API answered on 2026-12-23.
    'You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.',
    'Your credit balance is too low to access the Anthropic API.',
  ])('says so, and does not blame the retention: %s', async (message) => {
    const error = await failureOf(provider([400], 'claude-opus-5-6', message).propose());
    expect(error.failure).toBe('unavailable');
    expect(error.message).toBe(
      'The provider answered HTTP 400. The Anthropic account of the API key has no credit left or has reached its spending limit.',
    );
  });
});

describe('price table', () => {
  it('prices cache reads and writes, and the long-context tier of Haiku', () => {
    const cached = priceUsage('claude-opus-5-5', {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 1_000_000,
      cacheCreationInputTokens: 1_000_000,
    });
    expect(cached.estimatedCostUsd).toBeCloseTo(5.2, 10);
    expect(
      priceUsage('claude-haiku-5-5', { inputTokens: 200_000, outputTokens: 0 }).estimatedCostUsd,
    ).toBeCloseTo(0.1, 10);
  });

  it.each([
    ['claude-opus-5-6', 4 + 20],
    ['claude-sonnet-5-6', 2 + 10],
  ])('prices %s from the table', (model, usd) => {
    expect(
      priceUsage(model, { inputTokens: 1_000_000, outputTokens: 1_000_000 }).estimatedCostUsd,
    ).toBeCloseTo(usd, 10);
  });

  it('never prices an unknown model at zero', () => {
    expect(
      priceUsage('other', { inputTokens: 1000, outputTokens: 0 }).estimatedCostUsd,
    ).toBeGreaterThan(0);
  });
});
