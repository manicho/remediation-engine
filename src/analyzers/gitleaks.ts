import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { secretFingerprint } from '../domain/index.ts';
import type { Category, Finding, RevisionRef } from '../domain/index.ts';
import type { ToolRunner } from '../execution/index.ts';
import { toErrorMessage } from '../shared/index.ts';
import { parseSarif } from './sarif.ts';
import type { Analyzer, AnalyzerInput, AnalyzerRunResult } from './types.ts';

const TIMEOUT_MS = 8 * 60_000;

export interface GitleaksInput extends AnalyzerInput {
  /** Commits introduced by the pull request: `from..to` (merge-base..head). */
  readonly commitRange: { readonly from: string; readonly to: string };
}

export interface GitleaksOptions {
  readonly binaryPath: string;
  readonly toolVersion: string;
  readonly runner: ToolRunner;
}

/**
 * gitleaks CLI over `merge-base..head` with `--redact`: secret values never reach the engine.
 * Path exclusions are deliberately not applied to secrets (docs: ADR-003 concretions).
 */
export class GitleaksAnalyzer implements Analyzer {
  readonly id = 'gitleaks' as const;
  readonly categories: readonly Category[] = ['security.secret'];
  private readonly o: GitleaksOptions;

  constructor(options: GitleaksOptions) {
    this.o = options;
  }

  /**
   * Whether `text` holds something gitleaks reads as a secret; `null` when the scan did not run.
   * It scans from an empty directory, so no configuration or ignore file of a repository applies,
   * and `gitleaks:allow` comments are not honoured.
   */
  async containsSecret(text: string): Promise<boolean | null> {
    const tmp = await mkdtemp(join(tmpdir(), 'gitleaks-'));
    try {
      const res = await this.o.runner.run({
        command: this.o.binaryPath,
        args: [
          'stdin',
          '--redact',
          '--no-banner',
          '--no-color',
          '--ignore-gitleaks-allow',
          '--exit-code',
          '3',
        ],
        cwd: tmp,
        stdin: text,
        timeoutMs: 60_000,
      });
      if (res.timedOut) return null;
      return res.exitCode === 3 ? true : res.exitCode === 0 ? false : null;
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  async analyze(input: AnalyzerInput): Promise<AnalyzerRunResult> {
    const started = Date.now();
    const base = { analyzerId: this.id, toolVersion: this.o.toolVersion } as const;
    const range = (input as GitleaksInput).commitRange;
    const tmp = await mkdtemp(join(tmpdir(), 'gitleaks-'));
    try {
      const out = join(tmp, 'report.sarif');
      // The default rules and nothing of the repository: no `.gitleaks.toml`, no `.gitleaksignore`
      // (also looked up in the scanned directory, hence `.git`), no `gitleaks:allow` comments.
      const config = join(tmp, 'gitleaks.toml');
      await writeFile(config, '[extend]\nuseDefault = true\n');
      const res = await this.o.runner.run({
        command: this.o.binaryPath,
        args: [
          'git',
          '--redact',
          '--no-banner',
          '--no-color',
          '--ignore-gitleaks-allow',
          '--config',
          config,
          '--gitleaks-ignore-path',
          tmp,
          '--exit-code',
          '0',
          '--report-format',
          'sarif',
          '--report-path',
          out,
          '--log-opts',
          `${range.from}..${range.to}`,
          '.git',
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
          note: `exit code ${String(res.exitCode)}`,
        };
      }
      const raw = await readFile(out, 'utf8');
      const findings = mapGitleaksSarif(
        raw,
        input.workspaceDir,
        input.revision,
        this.o.toolVersion,
      );
      return {
        ...base,
        status: 'completed',
        findings,
        durationMs: Date.now() - started,
        rawOutput: raw,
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
}

export function mapGitleaksSarif(
  sarifText: string,
  workspaceDir: string,
  revision: RevisionRef,
  toolVersion: string,
): Finding[] {
  const log = parseSarif(sarifText, workspaceDir);
  return log.results.map((r) => {
    const commitSha = r.partialFingerprints['commitSha'] ?? 'unknown';
    const id = secretFingerprint({
      ruleId: r.ruleId,
      filePath: r.filePath,
      commitSha,
      locationKey: `${r.region.startLine}:${r.region.startColumn ?? 0}-${r.region.endLine}:${r.region.endColumn ?? 0}`,
    });
    return {
      id,
      category: 'security.secret',
      severity: 'high',
      source: { analyzerId: 'gitleaks', ruleId: r.ruleId, toolVersion },
      location: {
        filePath: r.filePath,
        startLine: r.region.startLine,
        endLine: r.region.endLine,
        ...(r.region.startColumn !== undefined ? { startColumn: r.region.startColumn } : {}),
        ...(r.region.endColumn !== undefined ? { endColumn: r.region.endColumn } : {}),
      },
      title: 'Exposed secret',
      message: `A possible secret (${r.ruleId}) was committed in ${commitSha.slice(0, 7)}. The value is not shown; rotate it.`,
      // Never carry the snippet: even redacted output is dropped on purpose.
      evidence: { redacted: true },
      remediable: null,
      deltaStatus: 'new' as const,
      revision,
    };
  });
}
