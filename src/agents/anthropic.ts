import Anthropic from '@anthropic-ai/sdk';
import { NO_USAGE, addUsage, priceUsage } from '../domain/index.ts';
import type { ProviderUsage, RemediationProposal, RemediationRequest } from '../domain/index.ts';
import { toErrorMessage } from '../shared/index.ts';
import { PROPOSAL_SCHEMA, SYSTEM_PROMPT, userMessage } from './prompt.ts';
import { AgentError } from './provider.ts';
import type { AgentProvider } from './provider.ts';

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** Haiku 5.5 has no server-side fallback: a refusal stays a refusal (ADR-019). */
const WITH_FALLBACK = new Set([
  'claude-opus-5-6',
  'claude-sonnet-5-6',
  'claude-opus-5-5',
  'claude-sonnet-5-5',
]);

/** Models the API only serves to organizations that retain data for 30 days (ADR-038). */
const NEEDS_RETENTION = new Set(['claude-opus-5-6']);

/** How the API says that the organization or workspace cannot spend more; it is also an HTTP 400. */
const NO_MONEY = /usage limits?\b|credit balance/i;

/**
 * What the report says when the API answers with an error status (ADR-041). The message of the API
 * only chooses the text: it is never copied.
 */
function statusDetail(status: number, message: string, model: string): string {
  if (status === 401 || status === 403)
    return `The provider rejected the API key (HTTP ${status}).`;
  const answered = `The provider answered HTTP ${status}.`;
  if (NO_MONEY.test(message)) {
    return `${answered} The Anthropic account of the API key has no credit left or has reached its spending limit.`;
  }
  return status === 400 && NEEDS_RETENTION.has(model)
    ? `${answered} ${model} is not available to organizations with zero data retention: if that is yours, set agent.model to claude-opus-5-5.`
    : answered;
}

export interface AnthropicProviderOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly effort: 'low' | 'medium' | 'high';
  /** Test seam: recorded HTTP responses replace the network. */
  readonly fetchImpl?: typeof fetch;
  /** SDK retries for transport errors, 429 and 5xx (docs §15.2). */
  readonly maxRetries?: number;
  /** Receives the prompt; only wired when `debug.logPrompts` is on. */
  readonly logPrompt?: (prompt: string) => void;
}

interface Usage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** The part of a Messages response this provider reads. */
interface Response {
  model: string;
  stop_reason: string | null;
  content: readonly { type: string; text?: string }[];
  usage: Usage & { iterations?: readonly (Usage & { model?: string | null })[] | null };
}

export class AnthropicProvider implements AgentProvider {
  readonly id = 'anthropic';
  private readonly o: AnthropicProviderOptions;
  private readonly client: Anthropic;

  constructor(options: AnthropicProviderOptions) {
    this.o = options;
    this.client = new Anthropic({
      apiKey: options.apiKey,
      // Only the key the workflow passes in: no other credential or endpoint from the environment.
      authToken: null,
      baseURL: 'https://api.anthropic.com',
      maxRetries: options.maxRetries ?? 2,
      ...(options.fetchImpl ? { fetch: options.fetchImpl } : {}),
    });
  }

  capabilities() {
    return { structuredOutput: true, modelId: this.o.model, maxContextTokens: 1_000_000 };
  }

  /**
   * One request, plus one retry when the answer is not a valid proposal. An answer cut at the token
   * limit is not retried: it would be cut, and billed, again.
   */
  async proposeRemediation(
    request: RemediationRequest,
    options: { timeoutMs: number; maxOutputTokens: number },
  ): Promise<RemediationProposal> {
    let spent: ProviderUsage = NO_USAGE;
    let problem = '';
    let model = this.o.model;
    let requests = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      requests++;
      const response = await this.send(request, options, spent, requests);
      const usage = usageOf(response, this.o.model);
      spent = addUsage(spent, usage);
      model = response.model;
      if (response.stop_reason === 'refusal') {
        throw new AgentError('refused', 'The provider refused the request.', model, spent, {
          requests,
        });
      }
      const parsed = parseProposal(response);
      if (typeof parsed === 'string') {
        problem = parsed;
        if (response.stop_reason === 'max_tokens') break;
        continue;
      }
      if (parsed.status === 'declined') {
        return {
          status: 'declined',
          reason: parsed.reason,
          usage: spent,
          model: response.model,
          requests,
        };
      }
      return {
        status: 'proposed',
        replacement: {
          startLine: request.region.startLine,
          endLine: request.region.endLine,
          code: parsed.replacement,
        },
        rationale: parsed.rationale,
        usage: spent,
        model: response.model,
        requests,
      };
    }
    throw new AgentError('invalid-output', problem, model, spent, { requests });
  }

  private async send(
    request: RemediationRequest,
    options: { timeoutMs: number; maxOutputTokens: number },
    spent: ProviderUsage,
    requests: number,
  ): Promise<Response> {
    const content = userMessage(request);
    this.o.logPrompt?.(`${SYSTEM_PROMPT}\n\n${content}`);
    try {
      return await this.client.beta.messages.create(
        {
          model: this.o.model,
          max_tokens: options.maxOutputTokens,
          system: SYSTEM_PROMPT,
          messages: [{ role: 'user', content }],
          output_config: {
            effort: this.o.effort,
            format: { type: 'json_schema', schema: PROPOSAL_SCHEMA },
          },
          ...(WITH_FALLBACK.has(this.o.model)
            ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const }
            : {}),
        },
        { timeout: options.timeoutMs },
      );
    } catch (e) {
      const status = e instanceof Anthropic.APIError ? e.status : undefined;
      const message = toErrorMessage(e);
      const keyRejected = status === 401 || status === 403;
      throw new AgentError(
        'unavailable',
        status === undefined
          ? `The provider could not be reached: ${message.slice(0, 200)}`
          : statusDetail(status, message, this.o.model),
        this.o.model,
        spent,
        { requests, keyRejected },
      );
    }
  }
}

/** Every attempt the API billed, at the price of the model that ran it. */
function usageOf(response: Response, requested: string): ProviderUsage {
  const iterations = response.usage.iterations?.length
    ? response.usage.iterations
    : [{ ...response.usage, model: response.model }];
  return iterations.reduce<ProviderUsage>(
    (sum, i) =>
      addUsage(
        sum,
        priceUsage(i.model ?? requested, {
          inputTokens: i.input_tokens ?? 0,
          outputTokens: i.output_tokens ?? 0,
          cacheReadInputTokens: i.cache_read_input_tokens ?? 0,
          cacheCreationInputTokens: i.cache_creation_input_tokens ?? 0,
        }),
      ),
    NO_USAGE,
  );
}

type Parsed =
  | { status: 'proposed'; replacement: string; rationale: string }
  | { status: 'declined'; reason: string };

/** The proposal, or why the response is not one. */
function parseProposal(response: Response): Parsed | string {
  if (response.stop_reason !== 'end_turn') {
    return response.stop_reason === 'max_tokens'
      ? 'The response was cut at the token limit.'
      : `The response stopped with "${String(response.stop_reason)}".`;
  }
  // Text before a `fallback` block belongs to the model that declined.
  const from = response.content.map((b) => b.type).lastIndexOf('fallback') + 1;
  const text = response.content
    .slice(from)
    .map((b) => (b.type === 'text' ? (b.text ?? '') : ''))
    .join('');
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return 'The response is not JSON.';
  }
  const field = (name: string): string =>
    typeof doc?.[name] === 'string' ? (doc[name] as string) : '';
  const status = field('status').toLowerCase();
  if (status === 'declined') {
    return { status, reason: field('reason').slice(0, 500) || 'No reason given.' };
  }
  if (status === 'proposed' && field('replacement').trim() !== '') {
    return {
      status,
      replacement: field('replacement'),
      rationale: field('rationale').slice(0, 500),
    };
  }
  return 'The response does not follow the proposal schema.';
}
