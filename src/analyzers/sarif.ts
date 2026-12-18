import { isAbsolute, relative } from 'node:path';
import { EngineError } from '../shared/index.ts';

export interface SarifRegion {
  readonly startLine: number;
  readonly endLine: number;
  readonly startColumn?: number;
  readonly endColumn?: number;
  readonly snippet?: string;
}

export interface SarifResult {
  readonly ruleId: string;
  readonly level?: string;
  readonly message: string;
  /** Repository-relative POSIX path. */
  readonly filePath: string;
  readonly region: SarifRegion;
  readonly partialFingerprints: Readonly<Record<string, string>>;
}

export interface SarifLog {
  readonly toolName: string;
  readonly results: SarifResult[];
}

interface RawLocation {
  physicalLocation?: {
    artifactLocation?: { uri?: string };
    region?: {
      startLine?: number;
      endLine?: number;
      startColumn?: number;
      endColumn?: number;
      snippet?: { text?: string };
    };
  };
}
interface RawResult {
  ruleId?: string;
  level?: string;
  message?: { text?: string };
  locations?: RawLocation[];
  partialFingerprints?: Record<string, string>;
}

/** Normalizes a SARIF artifact URI to a safe repository-relative POSIX path (or `undefined`). */
export function normalizeSarifPath(uri: string, workspaceDir: string): string | undefined {
  let path = uri.replace(/^file:\/\//, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    return undefined;
  }
  if (isAbsolute(path)) path = relative(workspaceDir, path);
  path = path.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  if (path === '' || path.startsWith('../') || path === '..' || isAbsolute(path)) return undefined;
  return path;
}

/** SARIF 2.1.0 → neutral results; the domain model is built by each analyzer (docs §16.6). */
export function parseSarif(text: string, workspaceDir: string): SarifLog {
  let doc: {
    version?: string;
    runs?: { tool?: { driver?: { name?: string } }; results?: RawResult[] }[];
  };
  try {
    doc = JSON.parse(text);
  } catch {
    throw new EngineError('ANALYZER_FAILED', 'The analyzer produced invalid SARIF (not JSON).');
  }
  if (doc.version !== '2.1.0' || !Array.isArray(doc.runs)) {
    throw new EngineError(
      'ANALYZER_FAILED',
      'The analyzer produced an unsupported SARIF document.',
    );
  }
  const results: SarifResult[] = [];
  let toolName = 'unknown';
  for (const run of doc.runs) {
    toolName = run.tool?.driver?.name ?? toolName;
    for (const r of run.results ?? []) {
      const loc = r.locations?.[0]?.physicalLocation;
      const uri = loc?.artifactLocation?.uri;
      const region = loc?.region;
      if (!r.ruleId || !uri || !region?.startLine) continue;
      const filePath = normalizeSarifPath(uri, workspaceDir);
      if (filePath === undefined) continue;
      results.push({
        ruleId: r.ruleId,
        ...(r.level !== undefined ? { level: r.level } : {}),
        message: r.message?.text ?? '',
        filePath,
        region: {
          startLine: region.startLine,
          endLine: region.endLine ?? region.startLine,
          ...(region.startColumn !== undefined ? { startColumn: region.startColumn } : {}),
          ...(region.endColumn !== undefined ? { endColumn: region.endColumn } : {}),
          ...(region.snippet?.text !== undefined ? { snippet: region.snippet.text } : {}),
        },
        partialFingerprints: r.partialFingerprints ?? {},
      });
    }
  }
  return { toolName, results };
}
