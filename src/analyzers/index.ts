/**
 * Analyzer port and adapters (Opengrep, OSV-Scanner, gitleaks, lockfile delta) plus SARIF mapping.
 *
 * Public API of the `analyzers` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'analyzers' as const;

export { GitleaksAnalyzer, mapGitleaksSarif } from './gitleaks.ts';
export type { GitleaksInput, GitleaksOptions } from './gitleaks.ts';
export { LOCKFILE_DELTA_ANALYZER_ID, computeLockfileDelta, parseLockfile } from './lockfile.ts';
export type { ChangedPackage, LockfileDelta, LockedPackage, ParsedLockfile } from './lockfile.ts';
export { OpengrepAnalyzer, mapOpengrepSarif } from './opengrep.ts';
export type { OpengrepOptions } from './opengrep.ts';
export { OsvScannerAnalyzer, mapOsvJson } from './osv-scanner.ts';
export type { OsvScannerOptions } from './osv-scanner.ts';
export { RuleCatalog } from './rule-catalog.ts';
export type { RuleMeta } from './rule-catalog.ts';
export { normalizeSarifPath, parseSarif } from './sarif.ts';
export type { SarifLog, SarifResult } from './sarif.ts';
export type { Analyzer, AnalyzerInput, AnalyzerRunResult } from './types.ts';
