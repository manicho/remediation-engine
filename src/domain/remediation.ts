import type { AgentRecord } from './agent.ts';
import type { SqliPatternId } from './findings.ts';
import type { DetectOnlyModeCode } from './modes.ts';
import type { VersionJump } from './versions.ts';

/** Abstention codes (docs Annex A.2). The last block was added in M2 (ADR-016). */
export const ABSTENTION_CODES = [
  'ABSTAIN_EXCLUDED_PATH',
  'ABSTAIN_BELOW_SEVERITY_THRESHOLD',
  'ABSTAIN_MAJOR_UPGRADE',
  'ABSTAIN_MINOR_DISABLED',
  'ABSTAIN_MINOR_REQUIRES_TESTS',
  'ABSTAIN_NO_FIX_AVAILABLE',
  'ABSTAIN_NO_ELIGIBLE_VERSION',
  'ABSTAIN_RELEASE_TOO_RECENT',
  'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE',
  'ABSTAIN_UPDATE_FAILED',
  'ABSTAIN_UNSUPPORTED_LOCKFILE',
  'ABSTAIN_NPM_WORKSPACES_UNSUPPORTED',
  'ABSTAIN_REGISTRY_UNREACHABLE',
  'ABSTAIN_REMEDIATION_DISABLED',
  'ABSTAIN_DEV_DEPENDENCY_EXCLUDED',
  'ABSTAIN_UNSUPPORTED_RANGE',
  'ABSTAIN_PATCH_TOO_LARGE',
  'ABSTAIN_PATTERN_NOT_SUPPORTED',
  'ABSTAIN_IDENTIFIER_POSITION',
  'ABSTAIN_MULTIPLE_STATEMENTS',
  'ABSTAIN_QUERY_BUILT_ELSEWHERE',
  'ABSTAIN_SECRET_IN_CONTEXT',
  'ABSTAIN_PROVIDER_NOT_CONFIGURED',
  'ABSTAIN_AGENT_CAP_REACHED',
  'ABSTAIN_AGENT_DECLINED',
  'ABSTAIN_AGENT_REFUSED',
  'ABSTAIN_AGENT_INVALID_OUTPUT',
  'ABSTAIN_AGENT_UNAVAILABLE',
] as const;
export type AbstentionCode = (typeof ABSTENTION_CODES)[number];

export const DISCARD_CODES = [
  'DISCARD_VERIFICATION_FAILED',
  'DISCARD_VERIFICATION_NOT_RUN',
  'DISCARD_NEW_FINDING_INTRODUCED',
  'DISCARD_COMBINED_REGRESSION',
] as const;
export type DiscardCode = (typeof DISCARD_CODES)[number];

export const PUBLISH_CODES = [
  'PUBLISH_SKIPPED_STALE_HEAD',
  'PUBLISH_SKIPPED_PR_CLOSED',
  'PUBLISH_SKIPPED_FOREIGN_COMMITS',
  'PUBLISH_BLOCKED_BY_RULES',
  'PUBLISH_APP_UNAVAILABLE',
] as const;
export type PublishCode = (typeof PUBLISH_CODES)[number];

export type DetectOnlyCode = DetectOnlyModeCode | 'DETECT_ONLY_CATEGORY';

export type RemediatorId = 'npm-dependency' | 'sqli-parameterize';

export type DependencyGroup = 'dependencies' | 'devDependencies' | 'optionalDependencies';

/** What a dependency remediation does (docs §13.5). */
export interface DependencyPlan {
  readonly kind: 'dependency';
  readonly packageName: string;
  readonly lockfilePath: string;
  /** Directory of `package.json` and the lockfile, relative to the repository root ('' = root). */
  readonly projectDir: string;
  readonly from: string;
  readonly to: string;
  readonly jump: Exclude<VersionJump, 'none' | 'major'>;
  readonly direct: boolean;
  readonly group?: DependencyGroup;
  readonly style: 'caret' | 'tilde' | 'exact' | 'in-range';
  readonly advisories: readonly string[];
  /**
   * The vulnerable package a direct dependency is updated for, as `name@version`, when it is not
   * the dependency itself but one it brings along (ADR-049).
   */
  readonly updatedFor?: string;
  /** Publication time of `to` (ISO 8601); also the `--before` cut-off tried first. */
  readonly publishedAt: string;
}

export type SqlDriver = 'pg' | 'mysql2';

/** What a SQL injection remediation may touch (docs §13.5). Offsets refer to the analyzed head. */
export interface SqliPlan {
  readonly kind: 'sqli';
  readonly patternId: SqliPatternId;
  readonly driver: SqlDriver;
  readonly filePath: string;
  /** Closest npm project above the file, when it is not the repository root (ADR-050). */
  readonly projectDir?: string;
  /** The interpolated call, the only code that may change (ADR-018). */
  readonly callRange: { readonly start: number; readonly end: number; readonly line: number };
  readonly callSha256: string;
  /** Enclosing function, the region the agent sees and rewrites. */
  readonly functionRange: { readonly startLine: number; readonly endLine: number };
}

export type RemediationPlan = DependencyPlan | SqliPlan;

/** Directory whose project a remediation belongs to ('' = repository root). */
export function projectDirOf(plan: RemediationPlan): string {
  return plan.projectDir ?? '';
}

/** The projects some remediations belong to, each one once: the repository root goes first. */
export const projectsOf = (remediations: readonly Pick<Remediation, 'plan'>[]): string[] =>
  [...new Set(remediations.map((r) => projectDirOf(r.plan)))].sort();

const parentDir = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** Directory of the closest `package-lock.json` above a file ('' = root, or none at all). */
export function enclosingProject(filePath: string, lockfiles: readonly string[]): string {
  const projects = new Set(lockfiles.map(parentDir));
  let dir = parentDir(filePath);
  while (dir !== '' && !projects.has(dir)) dir = parentDir(dir);
  return dir;
}

export type VerificationId = 'V1' | 'V2' | 'V3' | 'V4' | 'V5' | 'V6' | 'V7' | 'V8' | 'V9' | 'V10';
export type VerificationStatus = 'Passed' | 'Failed' | 'Not Run' | 'Not Applicable';

/** Reason codes of verification results (docs Annex A.4; extended in M2 and M3). */
export type VerificationReasonCode =
  | 'OK'
  | 'NO_TEST_SCRIPT'
  | 'NO_BUILD_SCRIPT'
  | 'NO_TSCONFIG'
  | 'NO_NPM_PROJECT'
  | 'BASELINE_ALREADY_FAILING'
  | 'REGRESSION'
  | 'TIMEOUT'
  | 'INSTALL_FAILED'
  | 'PASSED_ON_RETRY'
  | 'PATCH_DOES_NOT_APPLY'
  | 'OUT_OF_SCOPE_CHANGE'
  | 'DISALLOWED_REGISTRY_HOST'
  | 'SYNTAX_ERROR'
  | 'UNSUPPORTED_QUERY_SHAPE'
  | 'UNSUPPORTED_INTERPOLATION_CONTEXT'
  | 'PLACEHOLDER_MISMATCH'
  | 'PARAMETER_MISMATCH'
  | 'FINDING_STILL_PRESENT'
  | 'NEW_FINDING'
  | 'LOCKFILE_UNRESOLVABLE'
  | 'NOT_APPLICABLE_CATEGORY'
  | 'DYNAMIC_VERIFICATION_NOT_AVAILABLE'
  | 'VERIFIED_ON_DIFFERENT_SET'
  | 'ANALYZER_FAILED';

export type DynamicCheckId = 'V8' | 'V9' | 'V10';

/**
 * What the untrusted job reports about one dynamic check. It carries no free text: the trusted
 * side words every summary itself (ADR-017).
 */
export interface DynamicCheck {
  readonly checkId: DynamicCheckId;
  readonly status: VerificationStatus;
  readonly reasonCode: VerificationReasonCode;
  readonly durationMs: number;
}

/** The dynamic checks of one project, made with its own fixes and no others (ADR-050). */
export interface ProjectChecks {
  readonly checks: readonly DynamicCheck[];
  /** The checks only passed without the updates made for another package (ADR-049). */
  readonly withoutParentUpdates?: true;
}

export interface VerificationResult {
  readonly checkId: VerificationId;
  /** Remediation id, or `combined` for checks over all the fixes of a project. */
  readonly remediationId: string;
  /** Project of a dynamic check, when it is not the repository root (ADR-050). */
  readonly projectDir?: string;
  readonly status: VerificationStatus;
  readonly reasonCode: VerificationReasonCode;
  readonly mandatory: boolean;
  readonly evidence: { readonly summary: string; readonly durationMs: number };
  readonly executedIn: 'trusted-static' | 'untrusted-dynamic';
}

export interface Patch {
  readonly unifiedDiff: string;
  readonly sha256: string;
  readonly changedFiles: readonly string[];
  readonly changedLines: number;
  /** SHA-256 of every changed file after the patch; filled by `verify-static` (V1). */
  readonly results?: Readonly<Record<string, string>>;
}

export interface Remediation {
  readonly id: string;
  /** What it was made for, plus what `verify-static` saw disappear with it (ADR-046). */
  readonly findingIds: readonly string[];
  readonly remediatorId: RemediatorId;
  readonly plan: RemediationPlan;
  readonly patch: Patch;
  /** Conventional Commit subject and body, without trailers (publication appends them). */
  readonly commitMessage: string;
  readonly verification: readonly VerificationResult[];
  readonly status: 'candidate' | 'verified' | 'discarded';
  readonly discardCode?: DiscardCode;
  /** How the agent contributed (SQL injection fixes only, docs §14.1). */
  readonly agent?: AgentRecord;
}

export type DependencyRemediation = Remediation & { readonly plan: DependencyPlan };
export type SqliRemediation = Remediation & { readonly plan: SqliPlan };

/** Whether a fix updates a direct dependency only because of one it brings along (ADR-049). */
export const isParentUpdate = (r: Remediation): boolean =>
  r.plan.kind === 'dependency' && r.plan.updatedFor !== undefined;

export const isDependencyRemediation = (r: Remediation): r is DependencyRemediation =>
  r.plan.kind === 'dependency';
export const isSqliRemediation = (r: Remediation): r is SqliRemediation => r.plan.kind === 'sqli';

/** What the P2 pre-checks concluded about one SQL injection finding (docs §8.2). */
export type SqliFacts =
  | { readonly ok: true; readonly plan: SqliPlan }
  | { readonly ok: false; readonly code: AbstentionCode; readonly detail: string };

/** Whether a `scripts.test` entry is a real test command and not the `npm init` placeholder. */
export function isRealTestScript(script: unknown): boolean {
  return (
    typeof script === 'string' &&
    script.trim() !== '' &&
    !/^echo "Error: no test specified" && exit 1$/.test(script.trim())
  );
}

/** A published version newer than the installed one, with what the policy needs to judge it. */
export interface CandidateVersion {
  readonly version: string;
  /** ISO 8601 publication time from the registry. */
  readonly publishedAt?: string;
  readonly deprecated: boolean;
  /** Whether OSV lists known vulnerabilities for this exact version. */
  readonly vulnerable: boolean;
}

/**
 * Everything the dependency policy P1 needs about one finding, gathered beforehand by the
 * remediator so that the policy itself stays pure (docs §8.1).
 */
export interface DependencyFacts {
  readonly packageName: string;
  readonly from: string;
  readonly lockfilePath: string;
  readonly projectDir: string;
  readonly lockfileVersion: number;
  readonly workspaces: boolean;
  readonly direct: boolean;
  readonly group?: DependencyGroup;
  /** Specifier declared in `package.json` (direct dependencies only). */
  readonly declaredSpec?: string;
  readonly advisoryIds: readonly string[];
  /** Whether `package.json` defines a test script other than npm's placeholder. */
  readonly hasTestScript?: boolean;
  /** `min-release-age` of the project's `.npmrc`, in days. It comes from the pull request. */
  readonly projectMinReleaseAgeDays?: number;
  /** Whether any advisory names a fixed version. */
  readonly advisoriesWithFix: boolean;
  /** Published versions greater than `from`, ascending. */
  readonly candidates: readonly CandidateVersion[];
  /** Set when the registry or OSV could not be queried. */
  readonly lookupError?: string;
}
