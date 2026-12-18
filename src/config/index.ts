/**
 * Loads and validates .github/remediation-engine.yml from the base SHA and applies hard limits.
 *
 * Public API of the `config` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'config' as const;

export { DEFAULT_CONFIG, DEFAULT_PATH_EXCLUDES } from './defaults.ts';
export { CONFIG_PATH, loadConfig } from './load.ts';
export type { LoadedConfig } from './load.ts';
