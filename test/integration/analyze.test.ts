import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { ProcessToolRunner } from '../../src/execution/index.ts';
import { main } from '../../src/main.ts';
import { createLogger, schemaErrors } from '../../src/shared/index.ts';
import type { BuiltRepo } from '../helpers/repo-builder.ts';
import { buildRepo, lockWith } from '../helpers/repo-builder.ts';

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
