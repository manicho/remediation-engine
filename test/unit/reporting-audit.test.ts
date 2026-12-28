import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_FILES,
  buildRunRecord,
  readArtifact,
  writeArtifact,
} from '../../src/audit/index.ts';
import {
  SUMMARY_MARKER,
  renderComment,
  renderJobSummary,
  renderPullRequestBody,
} from '../../src/reporting/index.ts';
import type { PublicationRecord, Remediation } from '../../src/domain/index.ts';
import { schemaErrors } from '../../src/shared/index.ts';
import { planOf } from '../helpers/npm-world.ts';
import { analysis, secretFinding, xssFinding } from '../helpers/records.ts';

const record = (
  over = {},
  publication: PublicationRecord = { status: 'comment-created', commentId: 9 },
) =>
  buildRunRecord({ analysis: analysis(over), publication, finishedAt: '2026-12-18T00:02:00.000Z' });

describe('an update made for another package (ADR-049)', () => {
  const fix = (packageName: string, over: Partial<Remediation>, updatedFor?: string) =>
    ({
      id: packageName,
      findingIds: [packageName],
      remediatorId: 'npm-dependency',
      plan: {
        ...planOf(packageName),
        ...(updatedFor ? { updatedFor } : {}),
      },
      patch: { unifiedDiff: '', sha256: 'a'.repeat(64), changedFiles: [], changedLines: 0 },
      commitMessage: 'fix(deps): x',
      verification: [
        {
          checkId: 'V1',
          remediationId: packageName,
          status: 'Passed',
          reasonCode: 'OK',
          mandatory: true,
          evidence: { summary: '', durationMs: 0 },
          executedIn: 'trusted-static',
        },
      ],
      status: 'verified',
      ...over,
    }) as Remediation;
  const lost = { status: 'discarded', discardCode: 'DISCARD_COMBINED_REGRESSION' } as const;
  const withFixes = (...remediations: Remediation[]) => ({ ...record(), remediations });
  const without = 'The checks passed only without the update of `parent`.';

  it('is named with the package it is for', () => {
    const run = withFixes(fix('parent', {}, 'bad@1.0.0'));
    expect(schemaErrors('remediation-run', run)).toEqual([]);
    expect(renderPullRequestBody(run, 1)).toContain(
      '`parent` `1.0.0` → `1.0.1` (patch, direct, brings `bad@1.0.0` along)',
    );
  });

  it('is mentioned when the others were only checked without it', () => {
    const parent = fix('parent', lost, 'bad@1.0.0');
    expect(renderComment(withFixes(fix('a', {}), parent))).toContain(without);
    expect(renderComment(withFixes(fix('a', lost), parent))).not.toContain(without);
    expect(renderComment(withFixes(fix('a', {}), fix('parent', lost)))).not.toContain(without);
  });
});

describe('run record', () => {
  it('validates against the remediation-run schema', () => {
    expect(schemaErrors('remediation-run', record())).toEqual([]);
    const full = record({
      findings: {
        new: [xssFinding, secretFinding],
        preexistingSummary: { count: 1, byCategory: { 'security.sqli': 1 } },
      },
      decisions: [
        { findingId: xssFinding.id, action: 'abstain', code: 'DETECT_ONLY_CATEGORY', detail: 'd' },
      ],
    });
    expect(schemaErrors('remediation-run', full)).toEqual([]);
  });

  it('records the Node.js version of the dynamic verification (plan B6)', () => {
    const rec = buildRunRecord({
      analysis: analysis(),
      publication: { status: 'comment-created', commentId: 9 },
      nodeVersion: '22.11.0',
      finishedAt: '2026-12-18T00:02:00.000Z',
    });
    expect(rec.dynamicVerification).toEqual({ nodeVersion: '22.11.0' });
    expect(schemaErrors('remediation-run', rec)).toEqual([]);
    expect(record().dynamicVerification).toBeUndefined();
    expect(
      schemaErrors('remediation-run', { ...rec, dynamicVerification: { nodeVersion: 'v22 x' } })
        .length,
    ).toBeGreaterThan(0);
  });

  it('rejects documents that drift from the schema', () => {
    expect(
      schemaErrors('remediation-run', { ...record(), mode: 'WHATEVER' }).length,
    ).toBeGreaterThan(0);
    expect(schemaErrors('remediation-run', { ...record(), extra: 1 }).length).toBeGreaterThan(0);
    expect(
      schemaErrors('remediation-run', { ...record(), remediations: [{}] }).length,
    ).toBeGreaterThan(0);
  });

  it('writes validated artifacts, masks secrets and reads them back fail-closed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 're-audit-'));
    const a = analysis({
      errors: [{ code: 'X', stage: 's', message: `token ghp_${'z'.repeat(30)} leaked` }],
    });
    await writeArtifact(dir, ARTIFACT_FILES.analysis, 'analysis', a);
    const text = readFileSync(join(dir, 'analysis.json'), 'utf8');
    expect(text).not.toContain('ghp_');
    const back = await readArtifact(dir, ARTIFACT_FILES.analysis, 'analysis');
    expect(back).toMatchObject({ mode: 'FULL' });
    await expect(
      writeArtifact(dir, 'bad.json', 'analysis', { schemaVersion: '1.0.0' }),
    ).rejects.toMatchObject({
      code: 'ARTIFACT_SCHEMA_INVALID',
    });
  });

  it('refuses artifacts above the size cap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 're-audit-'));
    const big = analysis({
      errors: [{ code: 'X', stage: 's', message: 'x'.repeat(3 * 1024 * 1024) }],
    });
    await expect(writeArtifact(dir, 'big.json', 'analysis', big)).rejects.toThrow(/exceeds/);
  });
});

describe('report rendering', () => {
  it('S1: a clean run says there are no new findings', () => {
    const c = renderComment(record());
    expect(c).toContain(SUMMARY_MARKER);
    expect(c).toContain('No new findings');
    expect(c).toContain('remediation-engine:metadata');
    expect(c).not.toContain('| Finding |');
  });

  it('S5: lists findings, never the secret, and advises rotation', () => {
    const rec = record({
      findings: {
        new: [xssFinding, secretFinding],
        preexistingSummary: { count: 0, byCategory: {} },
      },
      decisions: [xssFinding, secretFinding].map((f) => ({
        findingId: f.id,
        action: 'abstain' as const,
        code: 'DETECT_ONLY_CATEGORY' as const,
        detail: '',
      })),
    });
    const c = renderComment(rec);
    expect(c).toContain('2 new findings');
    expect(c).toContain('`src/view.ts:12`');
    expect(c).toContain('`src/conf.js:1`');
    expect(c).toContain('rotate');
    expect(c).toContain('DETECT_ONLY_CATEGORY');
  });

  it('says why the model provider failed (ADR-041)', () => {
    const c = renderComment(
      record({
        findings: { new: [xssFinding], preexistingSummary: { count: 0, byCategory: {} } },
        decisions: [
          {
            findingId: xssFinding.id,
            action: 'abstain',
            code: 'ABSTAIN_AGENT_UNAVAILABLE',
            detail: 'The provider answered HTTP 400. The account | reached its limit.',
          },
        ],
      }),
    );
    expect(c).toContain(
      '`ABSTAIN_AGENT_UNAVAILABLE`: The provider answered HTTP 400. The account \\| reached its limit)',
    );
  });

  it('explains detection-only modes and configuration errors (S6, S10)', () => {
    const fork = renderComment(
      record({
        mode: 'DETECT_ONLY',
        modeReason: 'DETECT_ONLY_FORK',
        pullRequest: { ...analysis().pullRequest, origin: 'fork' },
      }),
    );
    expect(fork).toContain('Detection only');
    expect(fork).toContain('forks');
    const bad = renderComment(
      record({
        mode: 'DETECT_ONLY',
        modeReason: 'DETECT_ONLY_CONFIG_INVALID',
        config: {
          ...analysis().config,
          status: 'invalid',
          errors: ['/version must be equal to constant'],
        },
      }),
    );
    expect(bad).toContain('### Configuration error');
    expect(bad).toContain('`/version must be equal to constant`');
  });

  it('S11: a skipped run says why', () => {
    expect(
      renderJobSummary(record({ mode: 'SKIP', modeReason: 'SKIP_LABEL' }, { status: 'skipped' })),
    ).toContain('Skipped');
  });

  it('reports analyzers that did not complete as limitations (never a false all-clear)', () => {
    const c = renderComment(
      record({
        analyzers: [
          {
            id: 'gitleaks',
            version: '8',
            status: 'failed',
            durationMs: 1,
            note: 'head: exit code 2',
          },
        ],
      }),
    );
    expect(c).not.toContain('✅');
    expect(c).toContain('### Limitations');
  });

  it('explains a check that only passed when repeated (ADR-048)', () => {
    const run = {
      ...record(),
      combinedVerification: [
        {
          checkId: 'V10',
          scope: 'combined',
          status: 'Passed',
          reasonCode: 'PASSED_ON_RETRY',
          durationMs: 1,
          evidence: { summary: 's' },
        },
      ],
    } as unknown as ReturnType<typeof record>;
    const line =
      '- V10 Tests failed once with the fixes and passed when repeated (`PASSED_ON_RETRY`); it may be unstable.';
    for (const text of [renderComment(run), renderJobSummary(run), renderPullRequestBody(run, 1)]) {
      expect(text.split('\n')).toContain(line);
    }
  });

  it('neutralizes attacker-controlled text (mentions, pipes, backticks, HTML)', () => {
    const evil = {
      ...xssFinding,
      location: { filePath: 'a|b`@octocat <img src=x onerror=1>.ts', startLine: 1, endLine: 1 },
    };
    const c = renderComment(
      record({ findings: { new: [evil], preexistingSummary: { count: 0, byCategory: {} } } }),
    );
    // The mention only appears inside an inline code span, where GitHub does not notify.
    expect(c.replaceAll(/`[^`\n]*`/g, '')).not.toContain('@octocat');
    const row = c.split('\n').find((l) => l.includes('onerror')) ?? '';
    expect(row.startsWith('|')).toBe(true);
    // the pipe in the path is escaped, so the row still has exactly six cells
    expect(row.split(/(?<!\\)\|/).length).toBe(8);
    expect(row.match(/`/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('caps the table so the comment stays below the GitHub limit', () => {
    const many = Array.from({ length: 400 }, (_, i) => ({
      ...xssFinding,
      id: String(i).padStart(64, '0'),
    }));
    const c = renderComment(
      record({ findings: { new: many, preexistingSummary: { count: 0, byCategory: {} } } }),
    );
    expect(c.length).toBeLessThan(65_000);
    expect(c).toContain('and 350 more');
  });

  it('job summary adds analyzers and cost', () => {
    const s = renderJobSummary(record());
    expect(s).toContain('### Analyzers');
    expect(s).toContain('Actions minutes');
  });
});
