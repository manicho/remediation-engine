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

  constructor(failure: AgentFailure, message: string, model: string, usage?: ProviderUsage) {
    super(message);
    this.name = 'AgentError';
    this.failure = failure;
    this.model = model;
    this.usage = usage;
  }
}
