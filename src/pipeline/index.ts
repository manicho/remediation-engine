/**
 * Use cases per mode and hand-over between jobs.
 *
 * Public API of the `pipeline` module. Other modules must import from this file only.
 */
import type { RunMode } from '../domain/index.ts';
import { setOutput } from '../github/index.ts';
import { runAnalyze } from './analyze.ts';
import type { PipelineContext, RunOutcome } from './context.ts';
import { runCleanup } from './cleanup.ts';
import { runPropose } from './propose.ts';
import { runPublish } from './publish.ts';
import { runVerifyDynamic } from './verify-dynamic.ts';
import { runVerifyStatic } from './verify-static.ts';

export const MODULE_NAME = 'pipeline' as const;

export type { PipelineContext, RunOutcome } from './context.ts';
export { getInput } from './context.ts';
export { ENGINE_VERSION } from './version.ts';

/** Runs one mode of the engine and tells the next jobs how long it took (RF-27). */
export async function runMode(mode: RunMode, ctx: PipelineContext): Promise<RunOutcome> {
  const started = performance.now();
  try {
    return await dispatch(mode, ctx);
  } finally {
    setOutput('duration-ms', String(Math.round(performance.now() - started)), ctx.env);
  }
}

function dispatch(mode: RunMode, ctx: PipelineContext): Promise<RunOutcome> {
  switch (mode) {
    case 'analyze':
      return runAnalyze(ctx);
    case 'propose':
      return runPropose(ctx);
    case 'verify-static':
      return runVerifyStatic(ctx);
    case 'verify-dynamic':
      return runVerifyDynamic(ctx);
    case 'publish':
      return runPublish(ctx);
    case 'cleanup':
      return runCleanup(ctx);
  }
}
