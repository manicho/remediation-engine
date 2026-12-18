import { EngineError } from '../shared/index.ts';

export interface ToolAsset {
  readonly url: string;
  readonly sha256: string;
  /** `binary`: the download is the executable; `tar.gz`: extract `binaryPath` from the archive. */
  readonly kind: 'binary' | 'tar.gz';
  readonly binaryPath?: string;
}

export interface ToolEntry {
  readonly version: string;
  readonly assets: Readonly<Record<string, ToolAsset>>;
}

export type ToolsLock = Readonly<Record<string, ToolEntry>>;

const SHA256_RE = /^[0-9a-f]{64}$/;

/** Parses and strictly validates `tools/tools.lock.json`. */
export function parseToolsLock(json: string): ToolsLock {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new EngineError('TOOL_INSTALL_FAILED', 'tools.lock.json is not valid JSON.');
  }
  if (typeof data !== 'object' || data === null) {
    throw new EngineError('TOOL_INSTALL_FAILED', 'tools.lock.json must be an object.');
  }
  const lock: Record<string, ToolEntry> = {};
  for (const [name, raw] of Object.entries(data as Record<string, unknown>)) {
    const entry = raw as { version?: unknown; assets?: Record<string, Record<string, unknown>> };
    if (typeof entry.version !== 'string' || typeof entry.assets !== 'object') {
      throw new EngineError('TOOL_INSTALL_FAILED', `tools.lock.json: invalid entry "${name}".`);
    }
    const assets: Record<string, ToolAsset> = {};
    for (const [platform, a] of Object.entries(entry.assets)) {
      const url = a['url'];
      const sha = a['sha256'];
      const kind = a['kind'];
      if (
        typeof url !== 'string' ||
        !url.startsWith('https://') ||
        typeof sha !== 'string' ||
        !SHA256_RE.test(sha) ||
        (kind !== 'binary' && kind !== 'tar.gz')
      ) {
        throw new EngineError(
          'TOOL_INSTALL_FAILED',
          `tools.lock.json: invalid asset "${name}/${platform}".`,
        );
      }
      const binaryPath = a['binaryPath'];
      assets[platform] = {
        url,
        sha256: sha,
        kind,
        ...(typeof binaryPath === 'string' ? { binaryPath } : {}),
      };
    }
    lock[name] = { version: entry.version, assets };
  }
  return lock;
}
