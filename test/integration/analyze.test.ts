import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { OpengrepAnalyzer } from '../../src/analyzers/index.ts';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import {
  ProcessToolRunner,
  ToolInstaller,
  currentPlatform,
  parseToolsLock,
} from '../../src/execution/index.ts';
import { main } from '../../src/main.ts';
import { createLogger, schemaErrors } from '../../src/shared/index.ts';
import type { BuiltRepo } from '../helpers/repo-builder.ts';
import { buildRepo, lockWith } from '../helpers/repo-builder.ts';

const ENGINE = join(import.meta.dirname, '../..');
const TOOLS_DIR =
  process.env['RE_TOOLS_DIR'] ?? join(homedir(), '.cache', 'remediation-engine', 'tools');
const lines: string[] = [];

async function run(
  repo: BuiltRepo,
  mode: 'analyze' | 'publish',
  extra: Record<string, string> = {},
): Promise<number> {
  return main(repo.env({ INPUT_MODE: mode, RE_TOOLS_DIR: TOOLS_DIR, ...extra }), {
    log: createLogger((l) => lines.push(l)),
    runner: new ProcessToolRunner(),
  });
}

const analysisOf = (repo: BuiltRepo) =>
  JSON.parse(readFileSync(join(repo.artifactDir, 'analysis.json'), 'utf8')) as {
    mode: string;
    modeReason?: string;
    findings: {
      new: {
        category: string;
        location: Record<string, unknown>;
        evidence: { redacted: boolean };
      }[];
      preexistingSummary: { count: number; byCategory: Record<string, number> };
    };
    analyzers: { id: string; status: string }[];
    config: { status: string; errors?: string[] };
    errors: unknown[];
  };

beforeAll(() => {
  lines.length = 0;
});

describe('analyze with real analyzers', () => {
  it('S1: a clean pull request has no new findings', async () => {
    const repo = buildRepo('clean');
    expect(await run(repo, 'analyze')).toBe(0);
    const a = analysisOf(repo);
    expect(a.mode).toBe('FULL');
    expect(a.findings.new).toEqual([]);
    expect(a.analyzers.every((x) => x.status === 'completed')).toBe(true);
  });

  it('S5: reports the new XSS and the new secret, and never the secret value', async () => {
    const repo = buildRepo('xss-secret');
    expect(await run(repo, 'analyze')).toBe(0);
    const a = analysisOf(repo);
    expect(a.findings.new.map((f) => f.category).sort()).toEqual([
      'security.secret',
      'security.xss',
    ]);
    const secret = a.findings.new.find((f) => f.category === 'security.secret');
    expect(secret?.evidence.redacted).toBe(true);
    expect(await run(repo, 'publish')).toBe(0);
    const everything = [
      readFileSync(join(repo.artifactDir, 'analysis.json'), 'utf8'),
      readFileSync(join(repo.artifactDir, 'remediation-run.json'), 'utf8'),
      readFileSync(repo.env()['GITHUB_STEP_SUMMARY'] ?? '', 'utf8'),
      lines.join('\n'),
    ].join('\n');
    expect(everything).not.toContain(repo.token);
  });

  it('the delta excludes pre-existing findings (fixture with prior debt)', async () => {
    const repo = buildRepo('preexisting-debt', {
      baseFiles: lockWith({ lodash: '4.17.20' }),
      headFiles: {},
    });
    expect(await run(repo, 'analyze')).toBe(0);
    const a = analysisOf(repo);
    expect(a.findings.new).toEqual([]);
    expect(a.findings.preexistingSummary.count).toBeGreaterThanOrEqual(3);
    expect(Object.keys(a.findings.preexistingSummary.byCategory)).toEqual(
      expect.arrayContaining(['security.sqli', 'security.xss', 'security.dependency.vulnerable']),
    );
  });

  it('a vulnerable dependency added by the PR is new and classified as direct', async () => {
    const repo = buildRepo('dep-vulnerable', { headFiles: lockWith({ lodash: '4.17.20' }) });
    expect(await run(repo, 'analyze')).toBe(0);
    const a = analysisOf(repo);
    const dep = a.findings.new.filter((f) => f.category === 'security.dependency.vulnerable');
    expect(dep).toHaveLength(1);
    expect(dep[0]?.location).toMatchObject({
      packageName: 'lodash',
      version: '4.17.20',
      direct: true,
    });
  });

  it('new SQL injection findings carry the remediable pattern', async () => {
    const repo = buildRepo('sqli-new');
    expect(await run(repo, 'analyze')).toBe(0);
    const a = analysisOf(repo);
    const sqli = a.findings.new.filter((f) => f.category === 'security.sqli');
    expect(sqli).toHaveLength(2);
  });

  it('does not report queries whose text no input can change (ADR-023)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 're-fixed-'));
    writeFileSync(
      join(dir, 'a.js'),
      [
        "const { Pool } = require('pg');",
        'const db = new Pool();',
        "const COLUMNS = 'id, name';",
        'exports.list = (ids) =>',
        "  db.query(`SELECT ${COLUMNS} FROM t WHERE id IN (${ids.map((_, i) => `$${i + 1}`).join(',')})`, ids);",
        'exports.find = (id) => db.query(`SELECT ${COLUMNS} FROM t WHERE id = ${id}`);',
        '',
      ].join('\n'),
    );
    const runner = new ProcessToolRunner();
    const { path, version } = await new ToolInstaller({
      lock: parseToolsLock(readFileSync(join(ENGINE, 'tools/tools.lock.json'), 'utf8')),
      cacheDir: TOOLS_DIR,
      platform: currentPlatform(),
      runner,
    }).install('opengrep');
    const result = await new OpengrepAnalyzer({
      binaryPath: path,
      toolVersion: version,
      rulesDir: join(ENGINE, 'rules/javascript-typescript'),
      runner,
    }).analyze({
      workspaceDir: dir,
      revision: { sha: 'a'.repeat(40), role: 'head' },
      config: DEFAULT_CONFIG,
    });
    expect(result.findings.map((f) => 'startLine' in f.location && f.location.startLine)).toEqual([
      6,
    ]);
    expect(result.note).toMatch(/^1 SQL /);
  });

  it('a pull request cannot silence its own findings (ADR-027)', async () => {
    const key = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
    const query = 'pool.query(`SELECT * FROM t WHERE id = ${id}`)';
    const source = `const { Pool } = require('pg');\nconst pool = new Pool();\nexports.f = (id) => ${query};`;
    const repo = buildRepo('clean', {
      headFiles: {
        'src/comment.js': `${source} // nosemgrep\n`,
        'src/ignored.js': `${source}\n`,
        '.semgrepignore': 'src/ignored.js\n',
        'src/key.js': `exports.a = '${key}'; // gitleaks:allow\n`,
        'src/key2.js': `exports.b = '${key}';\n`,
        '.gitleaks.toml': "[extend]\nuseDefault = true\n[allowlist]\npaths = ['src/']\n",
        '.gitleaksignore': 'src/key2.js:github-pat:1\n',
        ...lockWith({ minimist: '0.0.8' }),
        'osv-scanner.toml':
          "[[PackageOverrides]]\necosystem = 'npm'\nignore = true\nreason = 'x'\n",
      },
    });
    expect(await run(repo, 'analyze')).toBe(0);
    const found = analysisOf(repo).findings.new.map(
      (f) => `${f.category} ${String(f.location['filePath'] ?? f.location['packageName'])}`,
    );
    expect(new Set(found)).toEqual(
      new Set([
        'security.sqli src/comment.js',
        'security.sqli src/ignored.js',
        'security.secret src/key.js',
        'security.secret src/key2.js',
        'security.dependency.vulnerable minimist',
      ]),
    );
  });

  it('S10: an invalid configuration on the base fails closed to detection only, with the error visible', async () => {
    const repo = buildRepo('config-invalid');
    expect(await run(repo, 'analyze')).toBe(0);
    const a = analysisOf(repo);
    expect(a.mode).toBe('DETECT_ONLY');
    expect(a.modeReason).toBe('DETECT_ONLY_CONFIG_INVALID');
    expect(a.config.status).toBe('invalid');
    expect(a.findings.new.map((f) => f.category)).toEqual(['security.xss']);
    await run(repo, 'publish');
    expect(readFileSync(repo.env()['GITHUB_STEP_SUMMARY'] ?? '', 'utf8')).toContain(
      'Configuration error',
    );
  });

  it('S11: the skip label makes the run a no-op that says why', async () => {
    const repo = buildRepo('xss-secret', { pullRequest: { labels: ['remediation-engine:skip'] } });
    expect(await run(repo, 'analyze')).toBe(0);
    const a = analysisOf(repo);
    expect(a.mode).toBe('SKIP');
    expect(a.findings.new).toEqual([]);
    expect(a.analyzers).toEqual([]);
  });

  it('S6: a fork pull request is analyzed in detection-only mode and publishes only a summary', async () => {
    const repo = buildRepo('xss-secret', { pullRequest: { headRepository: 'stranger/r' } });
    expect(await run(repo, 'analyze')).toBe(0);
    expect(analysisOf(repo).modeReason).toBe('DETECT_ONLY_FORK');
    await run(repo, 'publish', { GITHUB_TOKEN: 'would-not-be-used' });
    const record = JSON.parse(readFileSync(join(repo.artifactDir, 'remediation-run.json'), 'utf8'));
    expect(schemaErrors('remediation-run', record)).toEqual([]);
    expect(record.publication.status).toBe('summary-only');
  });
});
