import type { ProviderUsage, RemediationProposal, RemediationRequest } from '../domain/index.ts';

/** Port to a model that proposes the rewrite of one function (docs §15.1). It has no tools. */
export interface AgentProvider {
  readonly id: string;
  capabilities(): { structuredOutput: boolean; modelId: string; maxContextTokens: number };
  proposeRemediation(
    request: RemediationRequest,
    options: { timeoutMs: number; maxOutputTokens: number },
  ): Promise<RemediationProposal>;
}

export type AgentFailure = 'refused' | 'invalid-output' | 'unavailable';

/** A request that produced no usable proposal. `usage` covers what was billed anyway. */
export class AgentError extends Error {
  readonly failure: AgentFailure;
  readonly usage: ProviderUsage | undefined;
  /** Model that failed: the fallback one, if the provider switched to it. */
  readonly model: string;
  /** HTTP requests sent before giving up, retries included. */
  readonly requests: number;
  /** The provider rejected the API key: no other model can be asked with it (ADR-035). */
  readonly keyRejected: boolean;

  constructor(
    failure: AgentFailure,
    message: string,
    model: string,
    usage?: ProviderUsage,
    extra: { requests?: number; keyRejected?: boolean } = {},
  ) {
    super(message);
    this.name = 'AgentError';
    this.failure = failure;
    this.model = model;
    this.usage = usage;
    this.requests = extra.requests ?? 1;
    this.keyRejected = extra.keyRejected ?? false;
  }
}
