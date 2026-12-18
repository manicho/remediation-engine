/** Stable error codes of the engine (docs/MVP-IMPLEMENTATION.md §24.3). */
export const ENGINE_ERROR_CODES = [
  'CONFIG_INVALID',
  'TOOL_INSTALL_FAILED',
  'TOOL_CHECKSUM_MISMATCH',
  'TOOL_TIMEOUT',
  'ANALYZER_FAILED',
  'ARTIFACT_SCHEMA_INVALID',
  'GITHUB_API_ERROR',
  'AGENT_PROVIDER_ERROR',
  'INTERNAL_ERROR',
] as const;

export type EngineErrorCode = (typeof ENGINE_ERROR_CODES)[number];

/** Typed error carrying a stable code. The message must never contain secrets. */
export class EngineError extends Error {
  readonly code: EngineErrorCode;

  constructor(code: EngineErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'EngineError';
    this.code = code;
  }
}

export function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
