import { describe, expect, it } from 'vitest';
import { AgentError } from '../../src/agents/index.ts';
import type { AgentProvider } from '../../src/agents/index.ts';
import { loadConfig } from '../../src/config/index.ts';
import { SQLI_CASE_CLASSES, modelChain } from '../../src/domain/index.ts';
import type {
  AgentRouting,
  RemediationProposal,
  RemediationRequest,
  SqliContext,
} from '../../src/domain/index.ts';
import { proposeAll } from '../../src/pipeline/propose.ts';
import type { ProposeOptions } from '../../src/pipeline/propose.ts';
import { assessSqli } from '../../src/remediation/index.ts';
import { findingAt } from '../helpers/sqli.ts';
import { sourceOf } from '../quality/sqli-cases.ts';
import { EXTENDED_PUBLIC_CASES } from '../quality/sqli-extended.ts';

const CHEAP = 'claude-haiku-5-5';
const CAPABLE = 'claude-opus-5-5';
const usage = (usd: number) => ({ inputTokens: 100, outputTokens: 50, estimatedCostUsd: usd });

/** A function with a body: `bad` adds a statement to it. */
const CASE = EXTENDED_PUBLIC_CASES.find(
  (c) => c.fixed !== undefined && c.kind === 'literal' && c.code.startsWith('function'),
);
if (!CASE?.fixed) throw new Error('no literal case');

function contextOf(c: NonNullable<typeof CASE>, findingSuffix = ''): SqliContext {
  const source = sourceOf(c);
  const assessed = assessSqli(findingAt(c, source), source, 30);
  if (!('context' in assessed)) throw new Error(assessed.facts.code);
  const ctx = assessed.context;
  return findingSuffix === ''
    ? ctx
    : { ...ctx, findingId: `${ctx.findingId.slice(0, 63)}${findingSuffix}` };
}

const context = contextOf(CASE);
const good = context.request.region.code.replace(CASE.call, () => CASE.fixed as string);
/** Changes something besides the call: the pre-check must reject it. */
const bad = `${good}\n// extra`.replace(CASE.call, () => CASE.fixed as string).replace('{', '{ ;');

type Step =
  | { kind: 'propose'; code: string; requests?: number }
  | { kind: 'decline'; requests?: number }
  | { kind: 'fail'; failure: 'refused' | 'invalid-output' | 'unavailable'; keyRejected?: boolean };

/** A provider per model that answers from a script and records the calls it gets. */
function scripted(script: Record<string, Step[]>) {
  const calls: string[] = [];
  const providerFor = (model: string): AgentProvider => ({
    id: 'fake',
    capabilities: () => ({ structuredOutput: true, modelId: model, maxContextTokens: 1 }),
    proposeRemediation: async (request: RemediationRequest): Promise<RemediationProposal> => {
      calls.push(model);
      const step = script[model]?.shift();
      if (!step) throw new Error(`unexpected call to ${model}`);
      const cost = model === CHEAP ? 0.001 : 0.05;
      if (step.kind === 'fail') {
        throw new AgentError(step.failure, `${model} ${step.failure}`, model, usage(cost), {
          requests: step.failure === 'invalid-output' ? 2 : 1,
          keyRejected: step.keyRejected ?? false,
        });
      }
      const meta = { usage: usage(cost), model, requests: step.requests ?? 1 };
      return step.kind === 'decline'
        ? { status: 'declined', reason: 'no', ...meta }
        : {
            status: 'proposed',
            replacement: { startLine: request.region.startLine, endLine: 0, code: step.code },
            rationale: 'r',
            ...meta,
          };
    },
  });
  return { calls, providerFor };
}

function options(
  providerFor: ProposeOptions['providerFor'],
  chain: readonly string[] = [CHEAP, CAPABLE],
  requestBudget = 10,
): ProposeOptions {
  return { providerFor, chainOf: () => chain, requestBudget };
}

describe('model chain by case class (ADR-035)', () => {
  const routing = (r: Partial<AgentRouting>): AgentRouting => ({
    enabled: true,
    model: CHEAP,
    classes: ['literal'],
    ...r,
  });

  it('asks only the configured model by default', () => {
    const { config } = loadConfig(null, 'a'.repeat(40));
    expect(config.agent.routing.enabled).toBe(false);
    for (const caseClass of SQLI_CASE_CLASSES) {
      expect(modelChain(config.agent, caseClass)).toEqual(['claude-opus-5-6']);
    }
  });

  it('turned on, sends by default only the class that meets D1 to the cheaper model (ADR-038)', () => {
    const { config } = loadConfig(
      'version: 1\nagent:\n  routing:\n    enabled: true\n',
      'a'.repeat(40),
    );
    const cheaperFirst = SQLI_CASE_CLASSES.filter((k) => modelChain(config.agent, k).length === 2);
    expect(cheaperFirst).toEqual(['typescript']);
    expect(modelChain(config.agent, 'typescript')).toEqual([
      'claude-sonnet-5-6',
      'claude-opus-5-6',
    ]);
  });

  it('tries the cheaper model first only for the classes routed to it', () => {
    const agent = { model: CAPABLE, routing: routing({}) };
    expect(modelChain(agent, 'literal')).toEqual([CHEAP, CAPABLE]);
    expect(modelChain(agent, 'helper-call')).toEqual([CAPABLE]);
    expect(modelChain({ ...agent, routing: routing({ enabled: false }) }, 'literal')).toEqual([
      CAPABLE,
    ]);
    expect(modelChain({ ...agent, routing: routing({ model: CAPABLE }) }, 'literal')).toEqual([
      CAPABLE,
    ]);
  });

  it('reads the routing from the configuration of the base branch', () => {
    const yaml = [
      'version: 1',
      'agent:',
      `  model: ${CAPABLE}`,
      '  routing:',
      '    enabled: true',
      `    model: ${CHEAP}`,
      '    classes: [literal, typescript]',
    ].join('\n');
    const { config, status } = loadConfig(yaml, 'a'.repeat(40));
    expect(status.status).toBe('valid');
    expect(config.agent.model).toBe(CAPABLE);
    expect(config.agent.routing).toEqual({
      enabled: true,
      model: CHEAP,
      classes: ['literal', 'typescript'],
    });
    const wrong = loadConfig(`${yaml.replace('typescript', 'sql')}`, 'a'.repeat(40));
    expect(wrong.status.status).toBe('invalid');
  });
});

describe('escalation and resilience (ADR-035)', () => {
  it('keeps the cheaper proposal when it passes the pre-check', async () => {
    const { calls, providerFor } = scripted({ [CHEAP]: [{ kind: 'propose', code: good }] });
    const [outcome] = await proposeAll([context], options(providerFor));
    expect(calls).toEqual([CHEAP]);
    expect(outcome).toMatchObject({
      status: 'proposed',
      model: CHEAP,
      attempts: 1,
      requests: 1,
      caseClass: context.caseClass,
    });
    expect(outcome?.escalations).toBeUndefined();
  });

  it.each([
    ['precheck-failed', { kind: 'propose', code: bad } as Step],
    ['refused', { kind: 'fail', failure: 'refused' } as Step],
    ['invalid-output', { kind: 'fail', failure: 'invalid-output' } as Step],
    ['unavailable', { kind: 'fail', failure: 'unavailable' } as Step],
  ])('asks the capable model once when the cheaper one is %s', async (reason, step) => {
    const { calls, providerFor } = scripted({
      [CHEAP]: [step],
      [CAPABLE]: [{ kind: 'propose', code: good }],
    });
    const [outcome] = await proposeAll([context], options(providerFor));
    expect(calls).toEqual([CHEAP, CAPABLE]);
    expect(outcome).toMatchObject({
      status: 'proposed',
      model: CAPABLE,
      attempts: 2,
      escalations: [{ model: CHEAP, reason }],
    });
    // Both answers were billed: the outcome carries the sum.
    expect(outcome?.usage?.estimatedCostUsd).toBeCloseTo(0.051);
    expect(outcome?.requests).toBe(reason === 'invalid-output' ? 3 : 2);
  });

  it('keeps a decline of the cheaper model: abstaining is safe', async () => {
    const { calls, providerFor } = scripted({ [CHEAP]: [{ kind: 'decline' }] });
    const [outcome] = await proposeAll([context], options(providerFor));
    expect(calls).toEqual([CHEAP]);
    expect(outcome).toMatchObject({
      status: 'abstained',
      abstention: 'ABSTAIN_AGENT_DECLINED',
      model: CHEAP,
      attempts: 1,
    });
    expect(outcome?.escalations).toBeUndefined();
  });

  it('lets the last model have the last word, even a failing one', async () => {
    const refused = scripted({
      [CHEAP]: [{ kind: 'fail', failure: 'refused' }],
      [CAPABLE]: [{ kind: 'fail', failure: 'unavailable' }],
    });
    const [abstained] = await proposeAll([context], options(refused.providerFor));
    expect(abstained).toMatchObject({
      status: 'abstained',
      abstention: 'ABSTAIN_AGENT_UNAVAILABLE',
      model: CAPABLE,
      escalations: [{ model: CHEAP, reason: 'refused' }],
    });
    // A wrong proposal of the last model is not retried: verification discards it on record.
    const wrong = scripted({ [CAPABLE]: [{ kind: 'propose', code: bad }] });
    const [kept] = await proposeAll([context], options(wrong.providerFor, [CAPABLE]));
    expect(wrong.calls).toEqual([CAPABLE]);
    expect(kept).toMatchObject({ status: 'proposed', code: bad, attempts: 1 });
  });

  it('stops every request once the provider rejects the key', async () => {
    const other = contextOf(CASE, 'f');
    const { calls, providerFor } = scripted({
      [CHEAP]: [{ kind: 'fail', failure: 'unavailable', keyRejected: true }],
    });
    const outcomes = await proposeAll([context, other], options(providerFor));
    expect(calls).toEqual([CHEAP]);
    expect(outcomes[0]).toMatchObject({
      status: 'abstained',
      abstention: 'ABSTAIN_AGENT_UNAVAILABLE',
      model: CHEAP,
    });
    expect(outcomes[0]?.escalations).toBeUndefined();
    expect(outcomes[1]).toMatchObject({
      status: 'abstained',
      abstention: 'ABSTAIN_AGENT_UNAVAILABLE',
      attempts: 0,
    });
    expect(outcomes[1]?.status === 'abstained' && outcomes[1].detail).toMatch(/^Not asked: /);
  });

  it('counts retries and escalations against the request budget', async () => {
    const contexts = ['1', '2', '3'].map((s) => contextOf(CASE, s));
    const { calls, providerFor } = scripted({
      [CHEAP]: [
        { kind: 'fail', failure: 'invalid-output' },
        { kind: 'propose', code: bad, requests: 2 },
      ],
      [CAPABLE]: [{ kind: 'propose', code: good, requests: 2 }],
    });
    // Budget 6: the first context spends 4 (a retry, then the escalation). The second one has room
    // for the cheaper model only: its failing proposal stands, for verification to discard.
    // Nothing is left for the third.
    const outcomes = await proposeAll(contexts, options(providerFor, [CHEAP, CAPABLE], 6));
    expect(calls).toEqual([CHEAP, CAPABLE, CHEAP]);
    expect(outcomes.map((o) => o.requests ?? 0)).toEqual([4, 2, 0]);
    expect(outcomes[1]).toMatchObject({ status: 'proposed', code: bad, model: CHEAP, attempts: 1 });
    expect(outcomes[1]?.escalations).toBeUndefined();
    expect(outcomes[2]).toMatchObject({
      status: 'abstained',
      abstention: 'ABSTAIN_AGENT_CAP_REACHED',
      attempts: 0,
    });
  });

  it('abstains without a provider', async () => {
    const [outcome] = await proposeAll([context], options(undefined));
    expect(outcome).toMatchObject({
      status: 'abstained',
      abstention: 'ABSTAIN_PROVIDER_NOT_CONFIGURED',
      attempts: 0,
    });
  });
});
