import type { Decision } from './decisions.ts';
import type { ConfigStatus } from './config.ts';
import type { AnalyzerId, Category, Finding } from './findings.ts';
import type { ExecutionMode, ModeReason } from './modes.ts';
import type { PullRequestOrigin } from './pull-request.ts';
import type { PublishCode, Remediation, VerificationResult } from './remediation.ts';

export interface AnalyzerRunSummary {
  readonly id: AnalyzerId;
  readonly version: string;
  readonly status: 'completed' | 'failed' | 'timed_out' | 'skipped';
  readonly durationMs: number;
  readonly note?: string;
}

export interface RunError {
  readonly code: string;
  readonly stage: string;
  readonly message: string;
}

export interface PreexistingSummary {
  readonly count: number;
  readonly byCategory: Partial<Record<Category, number>>;
}

/** What happened to the remediation branch and its pull request (docs §20.2). */
export interface RemediationPublication {
  readonly status: 'created' | 'updated' | 'unchanged' | 'closed' | 'none' | 'skipped' | 'blocked';
  readonly code?: PublishCode;
  readonly detail?: string;
  readonly pullRequest?: number;
  readonly pullRequestUrl?: string;
  readonly branch?: string;
  readonly tipSha?: string;
}

export interface PublicationRecord {
  readonly status: 'comment-updated' | 'comment-created' | 'summary-only' | 'skipped';
  readonly commentId?: number;
  readonly reason?: string;
  readonly remediation?: RemediationPublication;
}

/** Final record of a run (`remediation-run.json`, docs §14.3). */
export interface RunRecord {
  readonly schemaVersion: '1.0.0';
  readonly engine: { readonly version: string; readonly commit?: string };
  readonly run: {
    readonly id: string;
    readonly attempt: number;
    readonly url?: string;
    readonly startedAt: string;
    readonly finishedAt: string;
  };
  readonly repository: string;
  readonly pullRequest: {
    readonly number: number;
    readonly headRef: string;
    readonly headSha: string;
    readonly baseRef: string;
    readonly baseSha: string;
    readonly mergeBaseSha?: string;
    readonly author: string;
    readonly origin: PullRequestOrigin;
  };
  readonly mode: ExecutionMode;
  readonly modeReason?: ModeReason;
  readonly config: {
    readonly status: ConfigStatus['status'];
    readonly sourceSha: string;
    readonly effectiveHash: string;
    readonly errors?: readonly string[];
  };
  readonly analyzers: readonly AnalyzerRunSummary[];
  readonly findings: {
    readonly new: readonly Finding[];
    readonly preexistingSummary: PreexistingSummary;
  };
  readonly decisions: readonly Decision[];
  readonly remediations: readonly Remediation[];
  readonly combinedVerification: readonly VerificationResult[];
  /** Environment of V8–V10 when they ran: the Node.js version of the project (plan B6). */
  readonly dynamicVerification?: { readonly nodeVersion: string };
  readonly publication: PublicationRecord;
  readonly cost: {
    readonly actionsMinutesByJob: Record<string, number>;
    readonly agentTokens: { readonly input: number; readonly output: number };
    readonly estimatedAgentCostUsd: number;
  };
  readonly errors: readonly RunError[];
}
