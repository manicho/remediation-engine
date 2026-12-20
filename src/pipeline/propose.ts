import { AgentError, AnthropicProvider } from '../agents/index.ts';
import type { AgentProvider } from '../agents/index.ts';
import { ARTIFACT_FILES, fileSha256, readArtifact, writeArtifact } from '../audit/index.ts';
import type { AnalysisArtifact, ProposalsArtifact } from '../audit/index.ts';
import type { ProposalOutcome, SqliContext } from '../domain/index.ts';
import { setOutput } from '../github/index.ts';
import { registerSecretsFromEnv, sha256Hex, stableStringify } from '../shared/index.ts';
import { artifactDir } from './analyze.ts';
import type { PipelineContext, RunOutcome } from './context.ts';
import { configOf, expectedDigest } from './inputs.ts';

const TIMEOUT_MS = 120_000;
const MAX_OUTPUT_TOKENS = 8000;

/**
 * `propose` job: asks the agent provider to rewrite each prepared function. It holds the API key
 * and nothing else: no checkout of the pull request, no token permissions, no code execution.
 */
export async function runPropose(ctx: PipelineContext): Promise<RunOutcome> {
  registerSecretsFromEnv(ctx.env);
  const dir = artifactDir(ctx);
  const analysis = await readArtifact<AnalysisArtifact>(
    dir,
    ARTIFACT_FILES.analysis,
    'analysis',
    expectedDigest(ctx.env, 'analysis'),
  );
  const contexts = analysis.mode === 'FULL' ? (analysis.sqliContexts ?? []) : [];
  const outcomes: ProposalOutcome[] = [];
  if (contexts.length > 0) {
    const config = configOf(analysis);
    const apiKey = ctx.env['ANTHROPIC_API_KEY']?.trim();
    const provider = apiKey
      ? new AnthropicProvider({
          apiKey,
          model: config.agent.model,
          effort: config.agent.effort,
          ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
          ...(config.debug.logPrompts
            ? { logPrompt: (p: string) => ctx.log.info(JSON.stringify(p)) }
            : {}),
        })
      : undefined;
    for (const context of contexts.slice(0, config.codeRemediation.sqli.maxPerPullRequest)) {
      const outcome = await propose(provider, context);
      outcomes.push(outcome);
      ctx.log.info(
        `${context.request.filePath}:${context.request.line}: ${
          outcome.status === 'proposed' ? 'proposed' : outcome.abstention
        }${outcome.usage ? ` (~$${outcome.usage.estimatedCostUsd.toFixed(4)})` : ''}`,
      );
    }
  }
  const artifact: ProposalsArtifact = {
    schemaVersion: '1.0.0',
    headSha: analysis.pullRequest.headSha,
    proposals: outcomes,
  };
  const path = await writeArtifact(dir, ARTIFACT_FILES.proposals, 'proposals', artifact);
  setOutput('proposals-sha256', await fileSha256(path), ctx.env);
  return { mode: 'propose', status: 'completed' };
}

async function propose(
  provider: AgentProvider | undefined,
  { findingId, request }: SqliContext,
): Promise<ProposalOutcome> {
  if (!provider) {
    return {
      findingId,
      attempts: 0,
      status: 'abstained',
      abstention: 'ABSTAIN_PROVIDER_NOT_CONFIGURED',
      detail: 'No Anthropic API key was passed to the workflow.',
    };
  }
  const base = { findingId, attempts: 1, contextSha256: sha256Hex(stableStringify(request)) };
  try {
    const answer = await provider.proposeRemediation(request, {
      timeoutMs: TIMEOUT_MS,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
    });
    const meta = { ...base, usage: answer.usage, model: answer.model };
    return answer.status === 'proposed'
      ? {
          ...meta,
          status: 'proposed',
          code: answer.replacement.code,
          rationale: answer.rationale,
        }
      : {
          ...meta,
          status: 'abstained',
          abstention: 'ABSTAIN_AGENT_DECLINED',
          detail: `The model declined: ${answer.reason}`,
        };
  } catch (e) {
    if (!(e instanceof AgentError)) throw e;
    return {
      ...base,
      model: e.model,
      ...(e.usage ? { usage: e.usage } : {}),
      status: 'abstained',
      abstention:
        e.failure === 'refused'
          ? 'ABSTAIN_AGENT_REFUSED'
          : e.failure === 'invalid-output'
            ? 'ABSTAIN_AGENT_INVALID_OUTPUT'
            : 'ABSTAIN_AGENT_UNAVAILABLE',
      detail: e.message,
    };
  }
}
