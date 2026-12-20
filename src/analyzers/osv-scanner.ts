import { realpathSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dependencyFingerprint } from '../domain/index.ts';
import type { AdvisoryRef, Finding, RevisionRef, Severity } from '../domain/index.ts';
import type { ToolRunner } from '../execution/index.ts';
import { EngineError, toErrorMessage } from '../shared/index.ts';
import type { LockfileDelta } from './lockfile.ts';
import { normalizeSarifPath } from './sarif.ts';
import type { AnalyzerInput, AnalyzerRunResult } from './types.ts';

const TIMEOUT_MS = 8 * 60_000;
/** OSV-Scanner exit codes: 0 clean, 1 vulnerabilities found, 128 no packages found. */
const OK_EXIT_CODES = new Set([0, 1, 128]);

export interface OsvScannerOptions {
  readonly binaryPath: string;
  readonly toolVersion: string;
  readonly runner: ToolRunner;
}

interface OsvVuln {
  id: string;
  aliases?: string[];
  summary?: string;
  database_specific?: { severity?: string };
  affected?: {
    package?: { name?: string; ecosystem?: string };
    ranges?: { events?: { fixed?: string }[] }[];
  }[];
}
interface OsvPackage {
  package: { name: string; version: string; ecosystem: string };
  vulnerabilities?: OsvVuln[];
  groups?: { ids: string[]; aliases?: string[]; max_severity?: string }[];
}
interface OsvOutput {
  results?: { source?: { path?: string }; packages?: OsvPackage[] }[];
}

function severityFromScore(score: number): Severity {
  if (score >= 9) return 'critical';
  if (score >= 7) return 'high';
  if (score >= 4) return 'medium';
  return score > 0 ? 'low' : 'info';
}

function severityFromLabel(label: string | undefined): Severity | undefined {
  switch (label?.toUpperCase()) {
    case 'CRITICAL':
      return 'critical';
    case 'HIGH':
      return 'high';
    case 'MODERATE':
    case 'MEDIUM':
      return 'medium';
    case 'LOW':
      return 'low';
    default:
      return undefined;
  }
}

const SEVERITY_ORDER: readonly Severity[] = ['info', 'low', 'medium', 'high', 'critical'];
const maxSeverity = (a: Severity, b: Severity): Severity =>
  SEVERITY_ORDER.indexOf(a) >= SEVERITY_ORDER.indexOf(b) ? a : b;

/** OSV-Scanner over the given lockfiles of one revision. */
export class OsvScannerAnalyzer {
  readonly id = 'osv-scanner' as const;
  private readonly o: OsvScannerOptions;

  constructor(options: OsvScannerOptions) {
    this.o = options;
  }

  async analyze(
    input: AnalyzerInput,
    lockfiles: readonly string[],
    delta: ReadonlyMap<string, LockfileDelta>,
  ): Promise<AnalyzerRunResult> {
    const base = { analyzerId: this.id, toolVersion: this.o.toolVersion } as const;
    if (lockfiles.length === 0) {
      return {
        ...base,
        status: 'completed',
        findings: [],
        durationMs: 0,
        note: 'no package-lock.json found',
      };
    }
    const tmp = await mkdtemp(join(tmpdir(), 'osv-'));
    try {
      // Replaces any `osv-scanner.toml` of the repository, which could ignore vulnerabilities.
      const config = join(tmp, 'osv-scanner.toml');
      await writeFile(config, '');
      const res = await this.o.runner.run({
        command: this.o.binaryPath,
        args: [
          'scan',
          'source',
          '--format',
          'json',
          '--config',
          config,
          ...lockfiles.flatMap((l) => ['-L', l]),
        ],
        cwd: input.workspaceDir,
        timeoutMs: TIMEOUT_MS,
        maxOutputBytes: 32 * 1024 * 1024,
      });
      if (res.timedOut) {
        return {
          ...base,
          status: 'timed_out',
          findings: [],
          durationMs: res.durationMs,
          note: 'timed out',
        };
      }
      if (res.exitCode === null || !OK_EXIT_CODES.has(res.exitCode) || res.truncated) {
        return {
          ...base,
          status: 'failed',
          findings: [],
          durationMs: res.durationMs,
          note: `exit code ${String(res.exitCode)}: ${res.stderr.trim().split('\n').slice(-1)[0] ?? ''}`,
        };
      }
      const findings =
        res.exitCode === 128
          ? []
          : // OSV-Scanner prints real paths; resolve symlinks (e.g. /var -> /private/var on macOS).
            mapOsvJson(
              res.stdout,
              { ...input, workspaceDir: realpathSync(input.workspaceDir) },
              delta,
              this.o.toolVersion,
            );
      return {
        ...base,
        status: 'completed',
        findings,
        durationMs: res.durationMs,
        ...(res.exitCode === 128 ? {} : { rawOutput: res.stdout }),
      };
    } catch (e) {
      return { ...base, status: 'failed', findings: [], durationMs: 0, note: toErrorMessage(e) };
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
}

/** Maps OSV-Scanner JSON to one finding per vulnerable `package@version` per lockfile. */
export function mapOsvJson(
  jsonText: string,
  input: { workspaceDir: string; revision: RevisionRef },
  delta: ReadonlyMap<string, LockfileDelta>,
  toolVersion: string,
): Finding[] {
  let doc: OsvOutput;
  try {
    doc = JSON.parse(jsonText) as OsvOutput;
  } catch {
    throw new EngineError('ANALYZER_FAILED', 'OSV-Scanner produced invalid JSON.');
  }
  const findings: Finding[] = [];
  for (const result of doc.results ?? []) {
    const lockfilePath = normalizeSarifPath(result.source?.path ?? '', input.workspaceDir);
    if (lockfilePath === undefined) continue;
    const info = delta.get(lockfilePath);
    for (const pkg of result.packages ?? []) {
      if (pkg.package.ecosystem !== 'npm') continue;
      const vulns = new Map((pkg.vulnerabilities ?? []).map((v) => [v.id, v]));
      const groups = pkg.groups?.length
        ? pkg.groups
        : [...vulns.keys()].map((id) => ({
            ids: [id],
            aliases: [] as string[],
            max_severity: undefined as string | undefined,
          }));
      const advisories: AdvisoryRef[] = [];
      let severity: Severity = 'info';
      for (const g of groups) {
        const representative = g.ids.find((i) => i.startsWith('GHSA-')) ?? g.ids[0] ?? '';
        const members = g.ids.map((i) => vulns.get(i)).filter((v): v is OsvVuln => v !== undefined);
        const fixed = new Set<string>();
        for (const v of members) {
          for (const a of v.affected ?? []) {
            if (a.package?.name !== pkg.package.name) continue;
            for (const r of a.ranges ?? [])
              for (const e of r.events ?? []) if (e.fixed) fixed.add(e.fixed);
          }
        }
        const score = Number(g.max_severity);
        const sev =
          (Number.isFinite(score) && g.max_severity !== '' && g.max_severity !== undefined
            ? severityFromScore(score)
            : undefined) ??
          members
            .map((m) => severityFromLabel(m.database_specific?.severity))
            .find((s) => s !== undefined) ??
          'medium';
        severity = maxSeverity(severity, sev);
        advisories.push({
          id: representative,
          aliases: [...new Set([...(g.aliases ?? []), ...g.ids])]
            .filter((a) => a !== representative)
            .sort(),
          url: `https://osv.dev/${representative}`,
          fixedVersions: [...fixed].sort(),
          severity: sev,
        });
      }
      if (advisories.length === 0) continue;
      advisories.sort((a, b) => a.id.localeCompare(b.id));
      const known = info?.head.get(`${pkg.package.name}@${pkg.package.version}`);
      const id = dependencyFingerprint({
        lockfilePath,
        packageName: pkg.package.name,
        version: pkg.package.version,
        advisoryIds: advisories.map((a) => a.id),
      });
      const via =
        known && known.dependencyPath.length > 1
          ? ` (via ${known.dependencyPath.join(' > ')})`
          : '';
      findings.push({
        id,
        category: 'security.dependency.vulnerable',
        severity,
        source: { analyzerId: 'osv-scanner', ruleId: advisories[0]?.id ?? 'osv', toolVersion },
        location: {
          lockfilePath,
          packageName: pkg.package.name,
          version: pkg.package.version,
          direct: known?.direct ?? false,
          ...(known ? { dependencyPath: known.dependencyPath } : {}),
        },
        title: `Vulnerable ${known?.direct === false ? 'transitive ' : known?.direct ? 'direct ' : ''}dependency`,
        message: `${pkg.package.name}@${pkg.package.version} is affected by ${advisories.map((a) => a.id).join(', ')}${via}.`,
        evidence: { advisories, redacted: false },
        remediable: null,
        deltaStatus: 'new',
        revision: input.revision,
      });
    }
  }
  return findings.sort((a, b) => a.id.localeCompare(b.id));
}
