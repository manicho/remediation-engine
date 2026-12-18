/**
 * Entrypoint of the JavaScript action: dispatches by the `mode` input.
 */
import { fileURLToPath } from 'node:url';
import { RUN_MODES, isRunMode } from './domain/index.ts';
import { ProcessToolRunner } from './execution/index.ts';
import { runMode } from './pipeline/index.ts';
import type { PipelineContext } from './pipeline/index.ts';
import {
  EngineError,
  createLogger,
  registerSecretsFromEnv,
  toErrorMessage,
} from './shared/index.ts';

/** Engine root: `dist/index.js` and `src/main.ts` both sit one level below it. */
const ENGINE_ROOT = fileURLToPath(new URL('..', import.meta.url));

export async function main(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<PipelineContext> = {},
): Promise<number> {
  const log = overrides.log ?? createLogger();
  const mode = (env['INPUT_MODE'] ?? '').trim();
  if (!isRunMode(mode)) {
    log.error(`Invalid mode "${mode}". Expected one of: ${RUN_MODES.join(', ')}.`);
    return 1;
  }
  registerSecretsFromEnv(env);
  const ctx: PipelineContext = {
    env,
    log,
    runner: new ProcessToolRunner(env),
    engineRoot: ENGINE_ROOT,
    now: () => new Date(),
    ...overrides,
  };
  try {
    const outcome = await runMode(mode, ctx);
    log.info(`remediation-engine: mode "${outcome.mode}" finished (${outcome.status}).`);
    return outcome.status === 'failed' ? 1 : 0;
  } catch (e) {
    const code = e instanceof EngineError ? e.code : 'INTERNAL_ERROR';
    log.error(`${code}: ${toErrorMessage(e)} (run ${env['GITHUB_RUN_ID'] ?? 'local'})`);
    return 1;
  }
}

// Skip auto-run when imported by tests.
if (!process.env['VITEST']) {
  process.exitCode = await main();
}
