/**
 * Remediators: deterministic dependency updates with npm, and SQL injection fixes whose rewrite an
 * agent provider proposes.
 *
 * Public API of the `remediation` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'remediation' as const;

export {
  DependencyRemediator,
  MAX_PATCH_BYTES,
  SIBLING_MARGIN_MS,
  commitMessage,
  lockVersions,
  remediationId,
} from './dependency.ts';
export type {
  AssessInput,
  ChainOutcome,
  ChainStep,
  DependencyRemediatorOptions,
  PinnedPackage,
} from './dependency.ts';
export { directDependents } from './dependents.ts';
export type { Dependent } from './dependents.ts';
export { fixTarget, judgeFix } from './fix-state.ts';
export type { FixTarget } from './fix-state.ts';
export { DEFAULT_REGISTRY, VersionCatalog, npmFlags } from './registry.ts';
export type { RegistryOptions } from './registry.ts';
export {
  MAX_REGION_CHARS,
  applyProposal,
  assessSqli,
  sqliCommitMessage,
  sqliRemediationId,
} from './sqli.ts';
export type { SqliAssessment } from './sqli.ts';
