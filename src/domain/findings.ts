import { createHash } from 'node:crypto';

export const CATEGORIES = [
  'security.dependency.vulnerable',
  'security.sqli',
  'security.xss',
  'security.command-injection',
  'security.path-traversal',
  'security.secret',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
export type Severity = (typeof SEVERITIES)[number];

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  info: 0,
};

/** Positive when `a` is more severe than `b`. */
export function compareSeverity(a: Severity, b: Severity): number {
  return SEVERITY_RANK[a] - SEVERITY_RANK[b];
}

export function isSeverity(value: unknown): value is Severity {
  return typeof value === 'string' && (SEVERITIES as readonly string[]).includes(value);
}

export function isCategory(value: unknown): value is Category {
  return typeof value === 'string' && (CATEGORIES as readonly string[]).includes(value);
}

export type AnalyzerId = 'opengrep' | 'osv-scanner' | 'gitleaks' | 'lockfile-delta';

export type SqliPatternId =
  | 'sqli.pg.template-literal'
  | 'sqli.pg.string-concat'
  | 'sqli.mysql2.template-literal'
  | 'sqli.mysql2.string-concat';

export interface RevisionRef {
  readonly sha: string;
  readonly role: 'merge-base' | 'head' | 'patched';
}

export interface AdvisoryRef {
  readonly id: string;
  readonly aliases: readonly string[];
  readonly url?: string;
  readonly fixedVersions: readonly string[];
  readonly severity?: Severity;
}

export interface CodeLocation {
  readonly filePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly startColumn?: number;
  readonly endColumn?: number;
}

export interface DependencyLocation {
  readonly lockfilePath: string;
  readonly packageName: string;
  readonly version: string;
  readonly direct: boolean;
  readonly dependencyPath?: readonly string[];
}

export type FindingLocation = CodeLocation | DependencyLocation;

export function isDependencyLocation(l: FindingLocation): l is DependencyLocation {
  return 'lockfilePath' in l;
}

export interface Finding {
  /** Equal to the fingerprint. */
  readonly id: string;
  readonly category: Category;
  readonly severity: Severity;
  readonly source: { analyzerId: AnalyzerId; ruleId: string; toolVersion: string };
  readonly location: FindingLocation;
  readonly title: string;
  readonly message: string;
  readonly evidence: {
    snippet?: string;
    advisories?: readonly AdvisoryRef[];
    sarifRef?: string;
    redacted: boolean;
  };
  readonly remediable: { patternId?: SqliPatternId } | null;
  readonly deltaStatus: 'new' | 'preexisting';
  readonly revision: RevisionRef;
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** Collapses whitespace and strips comments so that formatting edits keep the fingerprint. */
export function normalizeSnippet(snippet: string): string {
  return snippet
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Stable fingerprint of a code finding (docs §13.8). `occurrenceIndex` disambiguates repeats. */
export function codeFingerprint(input: {
  ruleId: string;
  filePath: string;
  snippet: string;
  occurrenceIndex: number;
}): string {
  return sha256(
    [input.ruleId, input.filePath, normalizeSnippet(input.snippet), input.occurrenceIndex].join(
      '|',
    ),
  );
}

export function dependencyFingerprint(input: {
  lockfilePath: string;
  packageName: string;
  version: string;
  advisoryIds: readonly string[];
}): string {
  return sha256(
    [
      'dep',
      input.lockfilePath,
      input.packageName,
      input.version,
      [...input.advisoryIds].sort().join(','),
    ].join('|'),
  );
}

/** `locationKey` stands for the redacted match: with `--redact` the value itself is never known. */
export function secretFingerprint(input: {
  ruleId: string;
  filePath: string;
  commitSha: string;
  locationKey: string;
}): string {
  return sha256(
    ['secret', input.ruleId, input.filePath, input.commitSha, input.locationKey].join('|'),
  );
}
