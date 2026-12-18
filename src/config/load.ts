import { parse } from 'yaml';
import type { ConfigStatus, EffectiveConfig } from '../domain/index.ts';
import { schemaErrors, sha256Hex, stableStringify, toErrorMessage } from '../shared/index.ts';
import { DEFAULT_CONFIG } from './defaults.ts';

export const CONFIG_PATH = '.github/remediation-engine.yml';
const MAX_CONFIG_BYTES = 64 * 1024;
/** Hard limit: artifacts of public repositories cannot be retained longer than 90 days. */
const PUBLIC_MAX_RETENTION_DAYS = 90;

export interface LoadedConfig {
  readonly config: EffectiveConfig;
  readonly status: ConfigStatus;
  readonly effectiveHash: string;
}

type Section = Record<string, unknown>;

/** Shallow-per-section merge: user values override defaults, arrays are replaced. */
function withDefaults(user: Section): EffectiveConfig {
  const d = DEFAULT_CONFIG as unknown as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...d };
  for (const [key, value] of Object.entries(user)) {
    const base = d[key];
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      base !== null &&
      typeof base === 'object'
    ) {
      merged[key] = deepMerge(base as Section, value as Section);
    } else {
      merged[key] = value;
    }
  }
  return merged as unknown as EffectiveConfig;
}

function deepMerge(base: Section, over: Section): Section {
  const out: Section = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const b = base[k];
    out[k] =
      v !== null &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      b !== null &&
      typeof b === 'object' &&
      !Array.isArray(b)
        ? deepMerge(b as Section, v as Section)
        : v;
  }
  return out;
}

function result(
  config: EffectiveConfig,
  status: ConfigStatus['status'],
  sourceSha: string,
  errors: readonly string[],
): LoadedConfig {
  return {
    config,
    status: { status, sourceSha, errors },
    effectiveHash: `sha256:${sha256Hex(stableStringify(config))}`,
  };
}

/**
 * Builds the effective configuration from the content of `.github/remediation-engine.yml` read at
 * the base SHA. Absent file → defaults. Any problem → fail-closed: defaults plus `invalid` status.
 */
export function loadConfig(
  content: string | null,
  sourceSha: string,
  options: { readonly repositoryIsPrivate?: boolean } = {},
): LoadedConfig {
  if (content === null) return result(DEFAULT_CONFIG, 'default', sourceSha, []);
  const invalid = (errors: string[]): LoadedConfig =>
    result(DEFAULT_CONFIG, 'invalid', sourceSha, errors);

  if (Buffer.byteLength(content, 'utf8') > MAX_CONFIG_BYTES) {
    return invalid([`file exceeds ${MAX_CONFIG_BYTES} bytes`]);
  }
  let doc: unknown;
  try {
    doc = parse(content, { schema: 'core', maxAliasCount: 20, strict: true });
  } catch (e) {
    return invalid([`YAML syntax error: ${toErrorMessage(e).split('\n')[0] ?? ''}`]);
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    return invalid(['the document must be a mapping with `version: 1`']);
  }
  const errors = schemaErrors('config', doc);
  if (errors.length > 0) return invalid(errors);

  const config = withDefaults(doc as Section);
  if (
    options.repositoryIsPrivate === false &&
    config.evidence.artifactRetentionDays > PUBLIC_MAX_RETENTION_DAYS
  ) {
    return invalid([
      `/evidence/artifactRetentionDays must be <= ${PUBLIC_MAX_RETENTION_DAYS} in public repositories`,
    ]);
  }
  return result(config, 'valid', sourceSha, []);
}
