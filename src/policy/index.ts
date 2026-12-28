/**
 * Evaluates remediation policies P1/P2/P3 and produces a decision for each finding.
 *
 * Public API of the `policy` module. Other modules must import from this file only.
 * Scope: execution modes, detection-only decisions, P1 (dependencies) and P2 (SQL injection).
 */
import {
  DETECT_ONLY_MODE_CODES,
  REMEDIATION_BRANCH_PREFIX,
  SKIP_LABEL,
  pullRequestOrigin,
} from '../domain/index.ts';
import type {
  Decision,
  DependencyFacts,
  DetectOnlyModeCode,
  EffectiveConfig,
  ExecutionMode,
  Finding,
  ModeReason,
  PullRequestContext,
  SqliFacts,
} from '../domain/index.ts';
import { decideDependency } from './dependencies.ts';
import { applyAgentCap, decideSqli } from './sqli.ts';

export {
  allowsParentUpdate,
  decideDependency,
  minReleaseAgeDays,
  minorStepProblem,
} from './dependencies.ts';
export { applyAgentCap, decideSqli } from './sqli.ts';

export const MODULE_NAME = 'policy' as const;

export interface ModeDecision {
  readonly mode: ExecutionMode;
  readonly reason?: ModeReason;
}

export interface ModeInput {
  readonly pullRequest: PullRequestContext;
  readonly dependencyBotAuthors: readonly string[];
  readonly configValid: boolean;
}

/**
 * Execution mode of a run (docs §9.2 step 2 and §4, S10–S11). `SKIP` wins over `DETECT_ONLY`;
 * among detect-only reasons the most restrictive source of untrust is reported first.
 */
export function decideExecutionMode(input: ModeInput): ModeDecision {
  const { pullRequest: pr } = input;
  if (pr.draft) return { mode: 'SKIP', reason: 'SKIP_DRAFT' };
  if (pr.labels.includes(SKIP_LABEL)) return { mode: 'SKIP', reason: 'SKIP_LABEL' };
  if (pr.headRef.startsWith(REMEDIATION_BRANCH_PREFIX)) {
    return { mode: 'SKIP', reason: 'SKIP_REMEDIATION_BRANCH' };
  }
  if (pullRequestOrigin(pr) === 'fork') return { mode: 'DETECT_ONLY', reason: 'DETECT_ONLY_FORK' };
  const author = pr.author.toLowerCase();
  if (input.dependencyBotAuthors.some((a) => a.toLowerCase() === author)) {
    return { mode: 'DETECT_ONLY', reason: 'DETECT_ONLY_DEPENDENCY_BOT' };
  }
  if (!input.configValid) return { mode: 'DETECT_ONLY', reason: 'DETECT_ONLY_CONFIG_INVALID' };
  return { mode: 'FULL' };
}

const MODE_DETAIL: Record<DetectOnlyModeCode, string> = {
  DETECT_ONLY_FORK: 'Pull requests from forks only receive detection (no secrets, no remediation).',
  DETECT_ONLY_DEPENDENCY_BOT: 'Pull requests from dependency-update bots only receive detection.',
  DETECT_ONLY_CONFIG_INVALID:
    'The configuration on the base branch is invalid; the engine fails closed to detection only.',
};

export interface FindingPolicyInput {
  readonly config: EffectiveConfig;
  /** Registry knowledge per dependency finding id (see `DependencyRemediator.assess`). */
  readonly dependencyFacts: ReadonlyMap<string, DependencyFacts>;
  /** Pre-check results per SQL injection finding id. */
  readonly sqliFacts?: ReadonlyMap<string, SqliFacts>;
  readonly nowMs: number;
}

/**
 * Decisions for the findings introduced by the pull request (docs §8.4). Outside `FULL` mode
 * every finding is detection-only; in `FULL` mode dependencies follow P1 and every other category
 * stays detection-only.
 * SQL injection follows P2, with the agent cap applied last.
 */
export function decideFindings(
  findings: readonly Finding[],
  mode: ModeDecision,
  input?: FindingPolicyInput,
): Decision[] {
  const decisions = findings.map((f): Decision => {
    if (
      mode.mode !== 'FULL' &&
      mode.reason !== undefined &&
      (DETECT_ONLY_MODE_CODES as readonly string[]).includes(mode.reason)
    ) {
      const code = mode.reason as DetectOnlyModeCode;
      return { findingId: f.id, action: 'abstain', code, detail: MODE_DETAIL[code] };
    }
    if (mode.mode === 'FULL' && input && f.category === 'security.dependency.vulnerable') {
      const facts = input.dependencyFacts.get(f.id);
      if (facts) return decideDependency(f, facts, input.config, input.nowMs);
    }
    if (mode.mode === 'FULL' && input && f.category === 'security.sqli') {
      const facts = input.sqliFacts?.get(f.id);
      if (facts) return decideSqli(f, facts, input.config);
    }
    return {
      findingId: f.id,
      action: 'abstain',
      code: 'DETECT_ONLY_CATEGORY',
      detail: 'Detection only in this version of the engine.',
    };
  });
  return input
    ? applyAgentCap(decisions, findings, input.config.codeRemediation.sqli.maxPerPullRequest)
    : decisions;
}
