import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeFingerprint } from '../domain/index.ts';
import type { Category, Finding } from '../domain/index.ts';
import type { ToolRunner } from '../execution/index.ts';
import {
  EngineError,
  hasFixedText,
  locateCall,
  parseSource,
  toErrorMessage,
} from '../shared/index.ts';
import { RuleCatalog } from './rule-catalog.ts';
import { parseSarif } from './sarif.ts';
import type { Analyzer, AnalyzerInput, AnalyzerRunResult } from './types.ts';

const TIMEOUT_MS = 8 * 60_000;

const TITLES: Partial<Record<Category, string>> = {
  'security.sqli': 'SQL injection',
  'security.xss': 'Cross-site scripting (XSS)',
  'security.command-injection': 'Command injection',
  'security.path-traversal': 'Path traversal',
};

export interface OpengrepOptions {
  readonly binaryPath: string;
  readonly toolVersion: string;
  readonly rulesDir: string;
  readonly runner: ToolRunner;
}

/** Opengrep with the engine's own rule pack (SQLi, XSS, command injection, path traversal). */
export class OpengrepAnalyzer implements Analyzer {
  readonly id = 'opengrep' as const;
  readonly categories: readonly Category[] = [
    'security.sqli',
    'security.xss',
    'security.command-injection',
    'security.path-traversal',
  ];
  private readonly o: OpengrepOptions;

  constructor(options: OpengrepOptions) {
    this.o = options;
  }

  async analyze(input: AnalyzerInput): Promise<AnalyzerRunResult> {
    const started = Date.now();
    const base = { analyzerId: this.id, toolVersion: this.o.toolVersion } as const;
    const tmp = await mkdtemp(join(tmpdir(), 'opengrep-'));
    try {
      const out = join(tmp, 'results.sarif');
      const excludes = input.config.paths.exclude.flatMap((p) => ['--exclude', p]);
      const res = await this.o.runner.run({
        command: this.o.binaryPath,
        args: [
          'scan',
          '--config',
          this.o.rulesDir,
          `--sarif-output=${out}`,
          '--quiet',
          '--disable-version-check',
          // A pull request cannot silence its own findings: neither `nosemgrep` comments nor a
          // `.semgrepignore` apply (a name nobody can foresee; the default exclusions stay).
          '--disable-nosem',
          `--semgrepignore-filename=.${randomUUID()}`,
          ...excludes,
          ...(input.targets ?? ['.']),
        ],
        cwd: input.workspaceDir,
        timeoutMs: TIMEOUT_MS,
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
      if (res.exitCode !== 0) {
        return {
          ...base,
          status: 'failed',
          findings: [],
          durationMs: res.durationMs,
          note: `exit code ${String(res.exitCode)}: ${res.stderr.trim().split('\n').slice(-1)[0] ?? ''}`,
        };
      }
      const raw = await readFile(out, 'utf8');
      const { findings, omitted } = await withoutFixedQueries(
        await this.map(raw, input),
        input.workspaceDir,
      );
      return {
        ...base,
        status: 'completed',
        findings,
        durationMs: Date.now() - started,
        rawOutput: raw,
        ...(omitted > 0
          ? {
              note: `${omitted} SQL ${omitted === 1 ? 'query' : 'queries'} built only from fixed text not reported`,
            }
          : {}),
      };
    } catch (e) {
      return {
        ...base,
        status: 'failed',
        findings: [],
        durationMs: Date.now() - started,
        note: toErrorMessage(e),
      };
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  /** Exposed for contract tests with recorded SARIF. */
  async map(sarifText: string, input: AnalyzerInput): Promise<Finding[]> {
    const catalog = await RuleCatalog.load(this.o.rulesDir);
    return mapOpengrepSarif(sarifText, input, catalog, this.o.toolVersion);
  }
}

/**
 * Drops the SQL injection findings of queries whose text no input can change (ADR-023). The rules
 * flag any interpolation; telling where a value comes from takes more than a pattern. A query that
 * cannot be read or followed stays reported.
 */
async function withoutFixedQueries(
  findings: readonly Finding[],
  workspaceDir: string,
): Promise<{ findings: Finding[]; omitted: number }> {
  const sources = new Map<string, ReturnType<typeof parseSource> | null>();
  const kept: Finding[] = [];
  for (const f of findings) {
    if (f.category === 'security.sqli' && 'filePath' in f.location) {
      const { filePath, startLine, startColumn } = f.location;
      let sf = sources.get(filePath);
      if (sf === undefined) {
        const text = await readFile(join(workspaceDir, filePath), 'utf8').catch(() => null);
        sf = text === null ? null : parseSource(filePath, text);
        sources.set(filePath, sf);
      }
      const call = sf ? locateCall(sf, startLine, startColumn) : undefined;
      const nameQuote = f.source.ruleId.startsWith('re.sqli.mysql2.') ? '`' : '"';
      if (call && hasFixedText(call, nameQuote)) continue;
    }
    kept.push(f);
  }
  return { findings: kept, omitted: findings.length - kept.length };
}

export function mapOpengrepSarif(
  sarifText: string,
  input: AnalyzerInput,
  catalog: RuleCatalog,
  toolVersion: string,
): Finding[] {
  const log = parseSarif(sarifText, input.workspaceDir);
  const enabled: Record<string, boolean> = {
    'security.xss': input.config.detection.xss,
    'security.command-injection': input.config.detection.commandInjection,
    'security.path-traversal': input.config.detection.pathTraversal,
  };
  const occurrences = new Map<string, number>();
  const findings: Finding[] = [];
  const sorted = [...log.results].sort(
    (a, b) => a.filePath.localeCompare(b.filePath) || a.region.startLine - b.region.startLine,
  );
  for (const r of sorted) {
    const rule = catalog.resolve(r.ruleId);
    if (!rule) {
      throw new EngineError('ANALYZER_FAILED', `Opengrep reported an unknown rule: ${r.ruleId}`);
    }
    if (enabled[rule.category] === false) continue;
    const snippet = r.region.snippet ?? '';
    const key = `${rule.id}|${r.filePath}|${snippet.replace(/\s+/g, ' ').trim()}`;
    const occurrenceIndex = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrenceIndex + 1);
    const id = codeFingerprint({ ruleId: rule.id, filePath: r.filePath, snippet, occurrenceIndex });
    findings.push({
      id,
      category: rule.category,
      severity: rule.severity,
      source: { analyzerId: 'opengrep', ruleId: rule.id, toolVersion },
      location: {
        filePath: r.filePath,
        startLine: r.region.startLine,
        endLine: r.region.endLine,
        ...(r.region.startColumn !== undefined ? { startColumn: r.region.startColumn } : {}),
        ...(r.region.endColumn !== undefined ? { endColumn: r.region.endColumn } : {}),
      },
      title: TITLES[rule.category] ?? rule.category,
      message: rule.message || r.message,
      evidence: { ...(snippet ? { snippet: snippet.trim() } : {}), redacted: false },
      remediable: rule.remediable && rule.patternId ? { patternId: rule.patternId } : null,
      deltaStatus: 'new',
      revision: input.revision,
    });
  }
  return findings;
}
