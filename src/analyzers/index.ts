/**
 * Analyzer port and adapters (Opengrep, OSV-Scanner, gitleaks, lockfile delta) plus SARIF mapping.
 *
 * Public API of the `analyzers` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'analyzers' as const;
