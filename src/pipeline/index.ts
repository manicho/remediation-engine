/**
 * Use cases per mode and hand-over between jobs.
 *
 * Public API of the `pipeline` module. Other modules must import from this file only.
 */
import type { RunMode } from '../domain/index.ts';
import { runAnalyze } from './analyze.ts';
import type { PipelineContext, RunOutcome } from './context.ts';
import { runPublish } from './publish.ts';

export const MODULE_NAME = 'pipeline' as const;

export type { PipelineContext, RunOutcome } from './context.ts';
export { getInput } from './context.ts';
export { ENGINE_VERSION } from './version.ts';

/** Runs one mode of the engine. `propose`, `verify-*` and `cleanup` arrive in later milestones. */
export async function runMode(mode: RunMode, ctx: PipelineContext): Promise<RunOutcome> {
  switch (mode) {
    case 'analyze':
      return runAnalyze(ctx);
    case 'publish':
      return runPublish(ctx);
    default:
      return { mode, status: 'noop' };
  }
}
