import { describe, expect, it } from 'vitest';
import type { AnalysisArtifact } from '../../src/audit/index.ts';
import type { ProposalOutcome } from '../../src/domain/index.ts';
import { withProposals } from '../../src/pipeline/proposals.ts';
import { renderComment } from '../../src/reporting/index.ts';
import { buildRunRecord } from '../../src/audit/index.ts';
import { SHA_A, analysis, xssFinding } from '../helpers/records.ts';

const finding = { ...xssFinding, category: 'security.sqli' as const };
const base = analysis({
  findings: { new: [finding], preexistingSummary: { count: 0, byCategory: {} } },
  decisions: [
    {
      findingId: finding.id,
      action: 'remediate',
      remediatorId: 'sqli-parameterize',
      plan: {} as never,
    },
  ],
  sqliContexts: [
    { findingId: finding.id, request: { promptTemplateVersion: 'sqli-parameterize@3' } },
  ] as unknown as NonNullable<AnalysisArtifact['sqliContexts']>,
});
const decided = (outcome: Partial<ProposalOutcome>) =>
  withProposals(base, {
    schemaVersion: '1.0.0',
    headSha: SHA_A,
    proposals: [
      { findingId: finding.id, attempts: 1, status: 'abstained', ...outcome } as ProposalOutcome,
    ],
  });

describe('abstentions of the agent (ADR-024)', () => {
  it('keep the model and the prompt, in the record and in the report', () => {
    const a = decided({
      abstention: 'ABSTAIN_AGENT_DECLINED',
      detail: 'The model declined: it is a column.',
      model: 'claude-opus-5-5',
    });
    expect(a.decisions[0]).toMatchObject({
      code: 'ABSTAIN_AGENT_DECLINED',
      agent: { model: 'claude-opus-5-5', promptTemplateVersion: 'sqli-parameterize@3' },
    });
    const record = buildRunRecord({
      analysis: a,
      publication: { status: 'comment-created' },
      finishedAt: '2026-12-19T00:00:00.000Z',
    });
    expect(renderComment(record)).toMatch(/ABSTAIN_AGENT_DECLINED.*claude-opus-5-5/);
  });

  it('name no model when none was asked', () => {
    const a = decided({ abstention: 'ABSTAIN_PROVIDER_NOT_CONFIGURED', detail: 'No key.' });
    expect(a.decisions[0]).not.toHaveProperty('agent');
  });
});
