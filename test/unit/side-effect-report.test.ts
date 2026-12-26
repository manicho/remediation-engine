import { describe, expect, it } from 'vitest';
import { buildRunRecord } from '../../src/audit/index.ts';
import type { Finding, Remediation, RunRecord } from '../../src/domain/index.ts';
import { renderComment, renderPullRequestBody } from '../../src/reporting/index.ts';
import { schemaErrors } from '../../src/shared/index.ts';
import { analysis, xssFinding } from '../helpers/records.ts';

const dependency = (id: string, packageName: string): Finding => ({
  ...xssFinding,
  id: id.repeat(64),
  category: 'security.dependency.vulnerable',
  location: {
    lockfilePath: 'package-lock.json',
    packageName,
    version: '1.0.0',
    direct: packageName === 'parent',
    dependencyPath: [packageName],
  },
  evidence: {
    advisories: [{ id: `GHSA-${packageName}`, aliases: [], fixedVersions: ['1.0.1'] }],
    redacted: false,
  },
});
const parent = dependency('a', 'parent');
const child = dependency('b', 'child');

const record = (over: Partial<Remediation> = {}): RunRecord => {
  const remediation: Remediation = {
    id: 'dep-1',
    findingIds: [parent.id, child.id],
    remediatorId: 'npm-dependency',
    plan: {
      kind: 'dependency',
      packageName: 'parent',
      lockfilePath: 'package-lock.json',
      projectDir: '',
      from: '1.0.0',
      to: '1.0.1',
      jump: 'patch',
      direct: true,
      style: 'caret',
      advisories: ['GHSA-parent'],
      publishedAt: '2026-01-01T00:00:00Z',
    },
    patch: { unifiedDiff: '', sha256: 'a'.repeat(64), changedFiles: [], changedLines: 0 },
    commitMessage: 'fix(deps): bump parent 1.0.0 -> 1.0.1 (GHSA-parent)',
    verification: [
      {
        checkId: 'V6',
        remediationId: 'dep-1',
        status: 'Passed',
        reasonCode: 'OK',
        mandatory: true,
        evidence: { summary: '', durationMs: 0 },
        executedIn: 'trusted-static',
      },
    ],
    status: 'verified',
    ...over,
  };
  const base = buildRunRecord({
    analysis: analysis({
      findings: { new: [parent, child], preexistingSummary: { count: 0, byCategory: {} } },
      decisions: [
        {
          findingId: parent.id,
          action: 'remediate',
          remediatorId: 'npm-dependency',
          plan: remediation.plan,
        },
        {
          findingId: child.id,
          action: 'abstain',
          code: 'ABSTAIN_TRANSITIVE_NOT_RESOLVABLE',
          detail: '',
        },
      ],
    }),
    publication: {
      status: 'comment-created',
      commentId: 9,
      remediation: { status: 'created', pullRequest: 12 },
    },
    finishedAt: '2026-12-18T00:02:00.000Z',
  });
  return { ...base, remediations: [remediation] };
};
const row = (text: string, name: string): string =>
  text.split('\n').find((l) => l.startsWith('|') && l.includes(`${name}@1.0.0`)) ?? '';

describe('a finding fixed by the update of another package (ADR-046)', () => {
  it('is reported as fixed in the comment and in the remediation pull request', () => {
    const run = record();
    expect(schemaErrors('remediation-run', run)).toEqual([]);
    const comment = renderComment(run);
    expect(comment).toContain('**2 new findings** introduced');
    expect(comment).toContain('**2 remediated in #12**');
    expect(row(comment, 'child')).toContain('✅ Fixed in #12');
    expect(comment).not.toContain('ABSTAIN_TRANSITIVE_NOT_RESOLVABLE');
    const body = renderPullRequestBody(run, 7);
    expect(body).toContain('Fixes 2 vulnerable dependencies');
    expect(row(body, 'child')).toContain('✅ Verified');
    expect(body).not.toContain('Pending findings');
  });

  it('gets its own reason back when that update is discarded', () => {
    const run = record({ status: 'discarded', discardCode: 'DISCARD_COMBINED_REGRESSION' });
    const comment = renderComment(run);
    expect(row(comment, 'parent')).toContain('DISCARD_COMBINED_REGRESSION');
    expect(row(comment, 'child')).toContain('ABSTAIN_TRANSITIVE_NOT_RESOLVABLE');
  });
});
