import type {
  AnalyzerId,
  Category,
  EffectiveConfig,
  Finding,
  RevisionRef,
} from '../domain/index.ts';

export interface AnalyzerInput {
  /** Checkout to analyze (a worktree of the revision). */
  readonly workspaceDir: string;
  readonly revision: RevisionRef;
  readonly config: EffectiveConfig;
  /** Files to analyze, relative to the workspace (default: all of it). Code analyzers only. */
  readonly targets?: readonly string[];
}

export interface AnalyzerRunResult {
  readonly analyzerId: AnalyzerId;
  readonly status: 'completed' | 'failed' | 'timed_out';
  readonly findings: Finding[];
  readonly durationMs: number;
  readonly toolVersion: string;
  /** Raw tool output kept as evidence (SARIF or JSON text). */
  readonly rawOutput?: string;
  /** Human-readable reason when not completed. Never contains secrets. */
  readonly note?: string;
}

export interface Analyzer {
  readonly id: AnalyzerId;
  readonly categories: readonly Category[];
  analyze(input: AnalyzerInput): Promise<AnalyzerRunResult>;
}
