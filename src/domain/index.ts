/**
 * Pure domain types and rules, without I/O.
 *
 * Public API of the `domain` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'domain' as const;

/** Execution modes of the engine: one per job of the reusable workflow. */
export const RUN_MODES = [
  'analyze',
  'propose',
  'verify-static',
  'verify-dynamic',
  'publish',
  'cleanup',
] as const;

export type RunMode = (typeof RUN_MODES)[number];

export function isRunMode(value: string): value is RunMode {
  return (RUN_MODES as readonly string[]).includes(value);
}
