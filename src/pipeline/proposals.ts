import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { ARTIFACT_FILES, readArtifact } from '../audit/index.ts';
import type { AnalysisArtifact, ProposalsArtifact } from '../audit/index.ts';
import { NO_USAGE, addUsage } from '../domain/index.ts';
import type { ProviderUsage } from '../domain/index.ts';
import { EngineError } from '../shared/index.ts';
import type { PipelineContext } from './context.ts';
import { expectedDigest } from './inputs.ts';

/**
 * The `proposals` artifact, pinned by the digest `propose` published (ADR-017). `undefined` when
 * there is nothing to read: no SQL injection context, or `propose` did not finish (empty digest).
 */
export async function loadProposals(
  ctx: PipelineContext,
  dir: string,
  analysis: AnalysisArtifact,
): Promise<ProposalsArtifact | undefined> {
  const digest = expectedDigest(ctx.env, 'proposals');
  if (!analysis.hasSqliCandidates || digest === '') return undefined;
  const path = join(dir, ARTIFACT_FILES.proposals);
  const present = await access(path).then(
    () => true,
    () => false,
  );
  if (!present) {
    if (digest === undefined) return undefined;
    throw new EngineError('ARTIFACT_SCHEMA_INVALID', 'The proposals artifact is missing.');
  }
  const proposals = await readArtifact<ProposalsArtifact>(
    dir,
    ARTIFACT_FILES.proposals,
    'proposals',
    digest,
  );
  const known = new Set((analysis.sqliContexts ?? []).map((c) => c.findingId));
  if (
    proposals.headSha !== analysis.pullRequest.headSha ||
    !proposals.proposals.every((p) => known.has(p.findingId))
  ) {
    throw new EngineError(
      'ARTIFACT_SCHEMA_INVALID',
      'The proposals belong to a different revision or set of findings.',
    );
  }
  return proposals;
}

/** Decisions as they stand once the agent has answered: its abstentions replace the plan. */
export function withProposals(
  analysis: AnalysisArtifact,
  proposals: ProposalsArtifact | undefined,
): AnalysisArtifact {
  const outcomes = new Map((proposals?.proposals ?? []).map((p) => [p.findingId, p]));
  const prompts = new Map(
    (analysis.sqliContexts ?? []).map((c) => [c.findingId, c.request.promptTemplateVersion]),
  );
  return {
    ...analysis,
    decisions: analysis.decisions.map((d) => {
      if (d.action !== 'remediate' || d.remediatorId !== 'sqli-parameterize') return d;
      const outcome = outcomes.get(d.findingId);
      if (outcome?.status === 'proposed') return d;
      const promptTemplateVersion = prompts.get(d.findingId);
      return {
        findingId: d.findingId,
        action: 'abstain',
        code: outcome?.abstention ?? 'ABSTAIN_AGENT_UNAVAILABLE',
        detail: outcome?.detail ?? 'The agent step did not report a result.',
        ...(outcome?.model && promptTemplateVersion
          ? {
              agent: {
                model: outcome.model,
                promptTemplateVersion,
                ...(outcome.caseClass ? { caseClass: outcome.caseClass } : {}),
                ...(outcome.escalations?.length ? { escalations: outcome.escalations } : {}),
              },
            }
          : {}),
      };
    }),
  };
}

export function totalUsage(proposals: ProposalsArtifact | undefined): ProviderUsage {
  return (proposals?.proposals ?? []).reduce(
    (sum, p) => (p.usage ? addUsage(sum, p.usage) : sum),
    NO_USAGE,
  );
}
