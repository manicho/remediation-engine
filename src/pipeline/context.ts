import type { Logger } from '../shared/index.ts';
import type { ToolRunner } from '../execution/index.ts';

/** Everything a pipeline mode needs from its environment; injectable for tests. */
export interface PipelineContext {
  readonly env: NodeJS.ProcessEnv;
  readonly log: Logger;
  readonly runner: ToolRunner;
  /** Root of the engine checkout (contains `rules/`, `tools/`, `package.json`). */
  readonly engineRoot: string;
  readonly now: () => Date;
  readonly fetchImpl?: typeof fetch;
}

/** Reads an action input the way the Actions runner exposes it (`INPUT_<NAME>`). */
export function getInput(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

export interface RunOutcome {
  readonly mode: string;
  readonly status: 'noop' | 'completed' | 'failed';
}
