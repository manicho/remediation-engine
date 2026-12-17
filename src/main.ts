/**
 * Entrypoint of the JavaScript action: dispatches by the `mode` input.
 */
import { RUN_MODES, isRunMode } from './domain/index.ts';
import { runMode } from './pipeline/index.ts';

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const mode = (env['INPUT_MODE'] ?? '').trim();
  if (!isRunMode(mode)) {
    console.log(`::error::Invalid mode "${mode}". Expected one of: ${RUN_MODES.join(', ')}.`);
    return 1;
  }
  const outcome = await runMode(mode);
  console.log(`remediation-engine: mode "${outcome.mode}" finished (${outcome.status}).`);
  return 0;
}

// Skip auto-run when imported by tests.
if (!process.env['VITEST']) {
  process.exitCode = await main();
}
