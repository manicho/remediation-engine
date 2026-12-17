/**
 * Use cases per mode and hand-over between jobs.
 *
 * Public API of the `pipeline` module. Other modules must import from this file only.
 */
import type { RunMode } from '../domain/index.ts';

export const MODULE_NAME = 'pipeline' as const;

export interface RunOutcome {
  readonly mode: RunMode;
  readonly status: 'noop';
}

/** Runs one mode of the engine. In M0 every mode is a no-op skeleton. */
export function runMode(mode: RunMode): Promise<RunOutcome> {
  return Promise.resolve({ mode, status: 'noop' });
}
