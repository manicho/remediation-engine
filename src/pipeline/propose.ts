import { AgentError, AnthropicProvider } from '../agents/index.ts';
import type { AgentProvider } from '../agents/index.ts';
import { ARTIFACT_FILES, fileSha256, readArtifact, writeArtifact } from '../audit/index.ts';
import type { AnalysisArtifact, ProposalsArtifact } from '../audit/index.ts';
import { NO_USAGE, addUsage, modelChain } from '../domain/index.ts';
import type {
  Escalation,
  EscalationReason,
  ProposalOutcome,
  ProviderUsage,
  SqliContext,
} from '../domain/index.ts';
import { setOutput } from '../github/index.ts';
import { registerSecretsFromEnv, sha256Hex, stableStringify } from '../shared/index.ts';
import { precheckSqliProposal } from '../verification/index.ts';
import { artifactDir } from './analyze.ts';
import type { PipelineContext, RunOutcome } from './context.ts';
import { configOf, expectedDigest } from './inputs.ts';

const TIMEOUT_MS = 120_000;
const MAX_OUTPUT_TOKENS = 8000;
/** Most requests one model may send for one context: the request and one retry. */
const REQUESTS_PER_MODEL = 2;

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
  let outcomes: ProposalOutcome[] = [];
  if (contexts.length > 0) {
    const config = configOf(analysis);
    const apiKey = ctx.env['ANTHROPIC_API_KEY']?.trim();
    const providers = new Map<string, AgentProvider>();
    const providerFor = apiKey
      ? (model: string): AgentProvider => {
          let provider = providers.get(model);
          if (!provider) {
            provider = new AnthropicProvider({
              apiKey,
              model,
              effort: config.agent.effort,
              ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
              ...(config.debug.logPrompts
                ? { logPrompt: (p: string) => ctx.log.info(JSON.stringify(p)) }
                : {}),
            });
            providers.set(model, provider);
          }
          return provider;
        }
      : undefined;
    const max = config.codeRemediation.sqli.maxPerPullRequest;
    outcomes = await proposeAll(contexts.slice(0, max), {
      providerFor,
      chainOf: (c) => modelChain(config.agent, c.caseClass),
      requestBudget: REQUESTS_PER_MODEL * max,
      onOutcome: (context, outcome) =>
        ctx.log.info(
          `${context.request.filePath}:${context.request.line}: ${
            outcome.status === 'proposed' ? `proposed by ${outcome.model}` : outcome.abstention
          }${outcome.escalations?.length ? ` after ${outcome.escalations.map((e) => `${e.model} (${e.reason})`).join(', ')}` : ''}${
            outcome.usage ? ` (~$${outcome.usage.estimatedCostUsd.toFixed(4)})` : ''
          }`,
        ),
    });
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

export interface ProposeOptions {
  /** `undefined` when no API key was passed. */
  readonly providerFor: ((model: string) => AgentProvider) | undefined;
  /** Models to ask for a context, in order (ADR-035). */
  readonly chainOf: (context: SqliContext) => readonly string[];
  /** Most HTTP requests for the whole pull request, retries and escalations included. */
  readonly requestBudget: number;
  readonly onOutcome?: (context: SqliContext, outcome: ProposalOutcome) => void;
}

/**
 * One outcome per context (ADR-035). A model is asked only while the request budget still covers
 * its request and retry; once the provider rejects the key, no other model or context is tried.
 */
export async function proposeAll(
  contexts: readonly SqliContext[],
  options: ProposeOptions,
): Promise<ProposalOutcome[]> {
  const outcomes: ProposalOutcome[] = [];
  let left = options.requestBudget;
  let keyRejected: string | undefined;
  for (const context of contexts) {
    const answer = keyRejected
      ? { outcome: abstained(context, 'ABSTAIN_AGENT_UNAVAILABLE', keyRejected) }
      : await proposeOne(context, options, left);
    const { outcome } = answer;
    left -= outcome.requests ?? 0;
    if (answer.keyRejected && outcome.status === 'abstained') {
      keyRejected = `Not asked: ${outcome.detail}`;
    }
    outcomes.push(outcome);
    options.onOutcome?.(context, outcome);
  }
  return outcomes;
}

function abstained(
  context: SqliContext,
  abstention: Extract<ProposalOutcome, { status: 'abstained' }>['abstention'],
  detail: string,
): ProposalOutcome {
  return {
    findingId: context.findingId,
    attempts: 0,
    caseClass: context.caseClass,
    status: 'abstained',
    abstention,
    detail,
  };
}

interface Answer {
  readonly outcome: ProposalOutcome;
  /** The provider rejected the API key: no further request can succeed. */
  readonly keyRejected?: boolean;
}

/**
 * Asks the models of the chain in order. The answer of the last model asked stands, whatever it
 * is; an earlier model's answer stands when it is a decline or a proposal that passes the
 * pre-check.
 */
async function proposeOne(
  context: SqliContext,
  options: ProposeOptions,
  budget: number,
): Promise<Answer> {
  const { findingId, request, caseClass } = context;
  if (!options.providerFor) {
    return {
      outcome: abstained(
        context,
        'ABSTAIN_PROVIDER_NOT_CONFIGURED',
        'No Anthropic API key was passed to the workflow.',
      ),
    };
  }
  const chain = options.chainOf(context);
  const contextSha256 = sha256Hex(stableStringify(request));
  const escalations: Escalation[] = [];
  let usage: ProviderUsage = NO_USAGE;
  let requests = 0;
  let attempts = 0;
  let last: ProposalOutcome | undefined;
  let keyRejected = false;
  for (const [i, model] of chain.entries()) {
    if (budget - requests < REQUESTS_PER_MODEL) break;
    attempts++;
    const answer = await ask(options.providerFor(model), context);
    usage = addUsage(usage, answer.usage);
    requests += answer.requests;
    const meta = {
      findingId,
      attempts,
      caseClass,
      contextSha256,
      usage,
      requests,
      model: answer.model,
      ...(escalations.length > 0 ? { escalations: [...escalations] } : {}),
    };
    last = { ...meta, ...answer.outcome };
    keyRejected = answer.keyRejected === true;
    if (keyRejected || i === chain.length - 1) break;
    const reason = escalationReason(context, answer.outcome);
    if (reason === undefined) break;
    escalations.push({ model: answer.model, reason });
  }
  return {
    outcome:
      last ??
      abstained(
        context,
        'ABSTAIN_AGENT_CAP_REACHED',
        'The request budget of the pull request was spent before this finding.',
      ),
    keyRejected,
  };
}

type Outcome =
  | { readonly status: 'proposed'; readonly code: string; readonly rationale: string }
  | {
      readonly status: 'abstained';
      readonly abstention: Extract<ProposalOutcome, { status: 'abstained' }>['abstention'];
      readonly detail: string;
    };

/**
 * Why the next model should be asked after `outcome`, or `undefined` when it stands. A decline
 * stands: abstaining is the safe answer, and asking the capable model again only adds its cost
 * (ADR-035).
 */
function escalationReason(context: SqliContext, outcome: Outcome): EscalationReason | undefined {
  if (outcome.status === 'proposed') {
    return precheckSqliProposal(context, outcome.code).ok ? undefined : 'precheck-failed';
  }
  switch (outcome.abstention) {
    case 'ABSTAIN_AGENT_DECLINED':
      return undefined;
    case 'ABSTAIN_AGENT_REFUSED':
      return 'refused';
    case 'ABSTAIN_AGENT_INVALID_OUTPUT':
      return 'invalid-output';
    default:
      return 'unavailable';
  }
}

async function ask(
  provider: AgentProvider,
  { request }: SqliContext,
): Promise<{
  outcome: Outcome;
  usage: ProviderUsage;
  model: string;
  requests: number;
  keyRejected?: boolean;
}> {
  try {
    const answer = await provider.proposeRemediation(request, {
      timeoutMs: TIMEOUT_MS,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
    });
    const meta = { usage: answer.usage, model: answer.model, requests: answer.requests };
    return answer.status === 'proposed'
      ? {
          ...meta,
          outcome: {
            status: 'proposed',
            code: answer.replacement.code,
            rationale: answer.rationale,
          },
        }
      : {
          ...meta,
          outcome: {
            status: 'abstained',
            abstention: 'ABSTAIN_AGENT_DECLINED',
            detail: `The model declined: ${answer.reason}`,
          },
        };
  } catch (e) {
    if (!(e instanceof AgentError)) throw e;
    return {
      usage: e.usage ?? NO_USAGE,
      model: e.model,
      requests: e.requests,
      outcome: {
        status: 'abstained',
        abstention:
          e.failure === 'refused'
            ? 'ABSTAIN_AGENT_REFUSED'
            : e.failure === 'invalid-output'
              ? 'ABSTAIN_AGENT_INVALID_OUTPUT'
              : 'ABSTAIN_AGENT_UNAVAILABLE',
        detail: e.message,
      },
      keyRejected: e.keyRejected,
    };
  }
}
