import ts from 'typescript';

/**
 * Whether a `tsconfig.json` names no file to check: an empty `files`, and nothing else that could
 * bring any. `tsc --noEmit` then fails or, with `references`, passes without checking anything.
 * With `extends` the other file may hold an `include`, so the answer is no.
 */
export function namesNoFiles(tsconfig: string): boolean {
  const { config, error } = ts.parseConfigFileTextToJson('tsconfig.json', tsconfig) as {
    config?: { files?: unknown; include?: unknown; extends?: unknown } | null;
    error?: unknown;
  };
  if (error !== undefined || !config) return false;
  const empty = (list: unknown): boolean => Array.isArray(list) && list.length === 0;
  return (
    empty(config.files) &&
    (config.include === undefined || empty(config.include)) &&
    config.extends === undefined
  );
}
