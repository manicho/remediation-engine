import type { SqliPatternId } from './findings.ts';
import type { AbstentionCode, SqlDriver } from './remediation.ts';

/** Version of the prompt template sent to the agent (docs §15.3). */
export const PROMPT_TEMPLATE_VERSION = 'sqli-parameterize@1';

/** Everything an agent provider receives about one finding (docs §13.3). Nothing else is sent. */
export interface RemediationRequest {
  readonly findingId: string;
  readonly ruleId: string;
  readonly patternId: SqliPatternId;
  readonly promptTemplateVersion: typeof PROMPT_TEMPLATE_VERSION;
  readonly driver: SqlDriver;
  readonly method: string;
  readonly language: 'javascript' | 'typescript';
  readonly filePath: string;
  /** Line of the interpolated call. */
  readonly line: number;
  /** The enclosing function. */
  readonly region: { readonly startLine: number; readonly endLine: number; readonly code: string };
  readonly fileContext: { readonly imports: readonly string[] };
  readonly constraints: {
    readonly maxChangedLines: number;
    readonly allowNewImports: false;
    readonly allowSignatureChange: false;
  };
}

export interface ProviderUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens?: number;
  readonly cacheCreationInputTokens?: number;
  /** From the versioned price table (`pricing.ts`). */
  readonly estimatedCostUsd: number;
}

export type RemediationProposal =
  | {
      readonly status: 'proposed';
      readonly replacement: {
        readonly startLine: number;
        readonly endLine: number;
        readonly code: string;
      };
      readonly rationale: string;
      readonly usage: ProviderUsage;
      readonly model: string;
    }
  | {
      readonly status: 'declined';
      readonly reason: string;
      readonly usage: ProviderUsage;
      readonly model: string;
    };

export interface AgentRecord {
  /** Model that produced the proposal (the fallback model, if one served it). */
  readonly model: string;
  readonly promptTemplateVersion: string;
  /** SHA-256 of the context sent to the provider. */
  readonly contextSha256: string;
  readonly usage: ProviderUsage;
  readonly rationale: string;
}

/** A SQL injection finding prepared by `analyze` for the `propose` job. */
export interface SqliContext {
  readonly findingId: string;
  readonly request: RemediationRequest;
}

/** What the `propose` job reports about one context. */
export type ProposalOutcome = {
  readonly findingId: string;
  readonly usage?: ProviderUsage;
  readonly model?: string;
  readonly contextSha256?: string;
  readonly attempts: number;
} & (
  | {
      readonly status: 'proposed';
      readonly code: string;
      readonly rationale: string;
    }
  | {
      readonly status: 'abstained';
      readonly abstention: AbstentionCode;
      readonly detail: string;
    }
);
