import { compareVersions, isPrerelease, parseVersion } from '../domain/index.ts';
import type { CandidateVersion } from '../domain/index.ts';
import { runNpm } from '../execution/index.ts';
import type { ToolRunner } from '../execution/index.ts';
import { toErrorMessage } from '../shared/index.ts';

export const DEFAULT_REGISTRY = 'https://registry.npmjs.org/';
export const OSV_QUERY_BATCH_URL = 'https://api.osv.dev/v1/querybatch';
/** Upper bound of versions asked to OSV per package: the minimal clean one is near the front. */
const MAX_CANDIDATES = 200;
const NPM_TIMEOUT_MS = 120_000;
/** OSV attempts per package: a network error, a timeout, 429 or 5xx is retried (npm retries itself). */
const OSV_ATTEMPTS = 3;
const OSV_TIMEOUT_MS = 30_000;

/** Errors only, and the registry the engine trusts. `runNpm` adds what keeps npm from running code. */
export function npmFlags(registry: string): string[] {
  return ['--loglevel=error', `--registry=${registry}`];
}

/** `npm view --json` yields an object, an array, or a bare string depending on the match count. */
function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
}

interface PublishedVersion {
  readonly version: string;
  readonly deprecated: boolean;
}

export interface RegistryOptions {
  readonly runner: ToolRunner;
  /** Neutral directory for `npm view`, so that no project `.npmrc` applies. */
  readonly neutralDir: string;
  readonly registry?: string;
  readonly fetchImpl?: typeof fetch;
  /** Wait before the first OSV retry, doubled for the next one (default 1000 ms). */
  readonly retryDelayMs?: number;
}

/** Registry and OSV knowledge about the versions of a package (`npm view` + OSV `querybatch`). */
export class VersionCatalog {
  private readonly o: RegistryOptions;
  private readonly cache = new Map<string, Promise<CandidateVersion[]>>();

  constructor(options: RegistryOptions) {
    this.o = options;
  }

  private async npmJson(args: string[]): Promise<unknown> {
    const res = await runNpm(
      this.o.runner,
      this.o.neutralDir,
      [...args, '--json', ...npmFlags(this.o.registry ?? DEFAULT_REGISTRY)],
      { timeoutMs: NPM_TIMEOUT_MS, maxOutputBytes: 16 * 1024 * 1024 },
    );
    if (res.exitCode !== 0 || res.timedOut) {
      const detail = res.timedOut ? 'timed out' : (res.stderr.trim().split('\n')[0] ?? '');
      throw new Error(`npm ${args[0] ?? ''} failed: ${detail || `exit ${String(res.exitCode)}`}`);
    }
    return res.stdout.trim() === '' ? undefined : JSON.parse(res.stdout);
  }

  /** Versions of `name` newer than `from` with their publication time and vulnerability status. */
  candidates(name: string, from: string): Promise<CandidateVersion[]> {
    const key = `${name}@${from}`;
    let hit = this.cache.get(key);
    if (!hit) {
      hit = this.load(name, from);
      this.cache.set(key, hit);
    }
    return hit;
  }

  private async load(name: string, from: string): Promise<CandidateVersion[]> {
    const times = asList(await this.npmJson(['view', name, 'time']))[0] as
      Record<string, string> | undefined;
    const listed = asList(
      await this.npmJson(['view', `${name}@>${from}`, 'version', 'deprecated']),
    );
    const published: PublishedVersion[] = [];
    for (const item of listed) {
      if (typeof item === 'string') published.push({ version: item, deprecated: false });
      else if (item && typeof item === 'object') {
        const o = item as { version?: unknown; deprecated?: unknown };
        if (typeof o.version === 'string') {
          published.push({
            version: o.version,
            deprecated: typeof o.deprecated === 'string' && o.deprecated !== '',
          });
        }
      }
    }
    const newer = published
      .filter((p) => parseVersion(p.version) !== null && compareVersions(p.version, from) > 0)
      .sort((a, b) => compareVersions(a.version, b.version));
    // Only releases the policy could pick are worth an OSV lookup.
    const askable = newer.filter((p) => !isPrerelease(p.version) && !p.deprecated);
    const probed = askable.slice(0, MAX_CANDIDATES);
    const vulnerable = await this.vulnerableVersions(
      name,
      probed.map((p) => p.version),
    );
    return newer.map((p) => ({
      version: p.version,
      ...(times?.[p.version] ? { publishedAt: times[p.version] as string } : {}),
      deprecated: p.deprecated,
      // Versions past the probe window are treated as vulnerable: never pick what was not checked.
      vulnerable: vulnerable.has(p.version) ? (vulnerable.get(p.version) as boolean) : true,
    }));
  }

  private async vulnerableVersions(
    name: string,
    versions: readonly string[],
  ): Promise<Map<string, boolean>> {
    const out = new Map<string, boolean>();
    if (versions.length === 0) return out;
    const res = await this.queryOsv(
      JSON.stringify({
        queries: versions.map((version) => ({ package: { name, ecosystem: 'npm' }, version })),
      }),
    );
    const body = (await res.json()) as {
      results?: { vulns?: unknown[]; next_page_token?: string }[];
    };
    const results = body.results ?? [];
    if (results.length !== versions.length) throw new Error('OSV returned an unexpected result.');
    versions.forEach((v, i) => {
      const r = results[i];
      out.set(v, (r?.vulns?.length ?? 0) > 0 || r?.next_page_token !== undefined);
    });
    return out;
  }

  /** POSTs one OSV batch, retrying what a later attempt can fix. */
  private async queryOsv(body: string): Promise<Response> {
    const doFetch = this.o.fetchImpl ?? fetch;
    let failure = '';
    for (let attempt = 0; attempt < OSV_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        const ms = (this.o.retryDelayMs ?? 1000) * 2 ** (attempt - 1);
        await new Promise((r) => setTimeout(r, ms));
      }
      try {
        const res = await doFetch(OSV_QUERY_BATCH_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'user-agent': 'remediation-engine' },
          body,
          signal: AbortSignal.timeout(OSV_TIMEOUT_MS),
        });
        if (res.ok) return res;
        failure = ` with HTTP ${String(res.status)}`;
        if (res.status !== 429 && res.status < 500) break;
      } catch (e) {
        failure = `: ${toErrorMessage(e)}`;
      }
    }
    throw new Error(`OSV query failed${failure}`);
  }
}
