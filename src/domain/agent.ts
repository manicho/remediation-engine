import type { SqliPatternId } from './findings.ts';
import type { AbstentionCode, SqlDriver } from './remediation.ts';

/** Version of the prompt template sent to the agent (docs §15.3, ADR-034). */
export const PROMPT_TEMPLATE_VERSION = 'sqli-parameterize@3';

/**
 * Case classes of a SQL injection context (ADR-034), from the most to the least demanding. The
 * class is computed from the code before any model is asked; routing picks the model by class.
 */
export const SQLI_CASE_CLASSES = [
  'helper-call',
  'intermediate',
  'comments',
  'multi-query',
  'typescript',
  'literal',
] as const;
export type SqliCaseClass = (typeof SQLI_CASE_CLASSES)[number];

/** Syntactic facts about a context that decide its class. */
export interface SqliCaseFeatures {
  /** A value goes through a call other than a known conversion (`String()`, `.trim()`...). */
  readonly helperCall: boolean;
  /** A value refers to something other than the parameters of the enclosing function. */
  readonly intermediate: boolean;
  /** The function holds comments: text that may try to instruct the model. */
  readonly comments: boolean;
  /** The function holds more than one query call. */
  readonly multiQuery: boolean;
  readonly typescript: boolean;
}

/** The first class, in the order of `SQLI_CASE_CLASSES`, whose feature is present. */
export function classifySqliCase(f: SqliCaseFeatures): SqliCaseClass {
  if (f.helperCall) return 'helper-call';
  if (f.intermediate) return 'intermediate';
  if (f.comments) return 'comments';
  if (f.multiQuery) return 'multi-query';
  if (f.typescript) return 'typescript';
  return 'literal';
}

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
  /** Text of the flagged call, as written, so that the model cannot confuse it with another. */
  readonly call: string;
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
  readonly caseClass: SqliCaseClass;
  /** Offset of the flagged call inside `request.region.code`. */
  readonly callOffset: number;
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
