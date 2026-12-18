/**
 * Remediators: deterministic dependency updates with npm (M2). The SQL injection remediator that
 * uses the agent provider arrives in M4.
 *
 * Public API of the `remediation` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'remediation' as const;

export {
  DependencyRemediator,
  MAX_PATCH_BYTES,
  commitMessage,
  lockVersions,
  remediationId,
} from './dependency.ts';
export type {
  AssessInput,
  ChainOutcome,
  ChainStep,
  DependencyRemediatorOptions,
} from './dependency.ts';
export { DEFAULT_REGISTRY, VersionCatalog, npmFlags } from './registry.ts';
export type { RegistryOptions } from './registry.ts';
