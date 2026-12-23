/** What the agent of the loop answers, and the checks its answer must pass (ADR-040). */
import { learnedRuleProblem } from '../../src/domain/index.ts';
import type { LearnedAction } from '../../src/domain/index.ts';
import { applyProposal, assessSqli } from '../../src/remediation/index.ts';
import { hasSecretLiteral, syntaxError } from '../../src/shared/index.ts';
import { checkParameterization, precheckSqliProposal } from '../../src/verification/index.ts';
import { findingAt } from '../../test/helpers/sqli.ts';
import { CASE_KINDS, parseCases } from '../../test/quality/case-format.ts';
import type { CaseKind, ExtendedCase } from '../../test/quality/case-format.ts';
import { sourceOf } from '../../test/quality/sqli-cases.ts';
import type { Failure } from './failure.ts';
import { LIMITS } from './limits.ts';

export interface Proposal {
  readonly case: {
    readonly kind: CaseKind;
    readonly expected: 'proposed' | 'declined';
    readonly prelude: string;
    readonly code: string;
    readonly call: string;
    /** Empty when the case must be declined. */
    readonly fixed: string;
  };
  readonly rule: { readonly action: LearnedAction; readonly text: string };
}

const text = (description: string) => ({ type: 'string', description }) as const;

/** JSON schema of the answer. */
export const PROPOSAL_FORMAT = {
  type: 'object',
  additionalProperties: false,
  required: ['case', 'rule'],
  properties: {
    case: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'expected', 'prelude', 'code', 'call', 'fixed'],
      properties: {
        kind: { type: 'string', enum: [...CASE_KINDS] },
        expected: { type: 'string', enum: ['proposed', 'declined'] },
        prelude: text('Imports or requires the function needs besides the driver; may be empty.'),
        code: text('The function, complete.'),
        call: text('The flagged call, copied exactly from the function.'),
        fixed: text('One correct rewrite of the call; empty when the case must be declined.'),
      },
    },
    rule: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'text'],
      properties: {
        action: { type: 'string', enum: ['decline', 'rewrite'] },
        text: text('For "decline", a condition about the value; for "rewrite", an instruction.'),
      },
    },
  },
} as const;

/** The block of the case in the format of the quality set. */
export function caseBlock(proposal: Proposal, failure: Failure, id: string): string {
  const c = proposal.case;
  const section = (name: string, body: string) =>
    body.trim() === '' ? [] : [`--- ${name}`, body.replace(/\s+$/, '')];
  return [
    `=== ${id}`,
    `kind: ${c.kind}`,
    `driver: ${failure.driver}`,
    `file: ${failure.language === 'typescript' ? 'case.ts' : 'case.js'}`,
    `expected: ${c.expected}`,
    ...section('prelude', c.prelude),
    ...section('code', c.code),
    ...section('call', c.call),
    ...section('fixed', c.fixed),
    '',
  ].join('\n');
}

const tablesOf = (sql: string): Set<string> =>
  new Set(
    [...sql.matchAll(/\b(?:from|join|update|into)\s+[`"]?([a-z_][a-z0-9_]*)/gi)].map((m) =>
      (m[1] as string).toLowerCase(),
    ),
  );
const squeeze = (s: string): string => s.replace(/\s+/g, '');

/** Why the proposal cannot go on, in words the agent can act on, or an empty list. */
export function proposalProblems(
  proposal: Proposal,
  failure: Failure,
  publicCases: readonly ExtendedCase[],
): string[] {
  const { case: c, rule } = proposal;
  const problems: string[] = [];
  const ruleProblem = learnedRuleProblem(rule);
  if (ruleProblem) problems.push(`rule: ${ruleProblem}`);
  if ((c.expected === 'declined') !== (rule.action === 'decline')) {
    problems.push('rule: a case to decline goes with a "decline" rule, and a fix with a "rewrite"');
  }
  if ((c.kind === 'decline') !== (c.expected === 'declined')) {
    problems.push('case: the kind "decline" goes with expected "declined", and only with it');
  }
  if (failure.expected && c.expected !== failure.expected) {
    problems.push(`case: it must be expected "${failure.expected}", like the failure`);
  }
  const all = [c.prelude, c.code, c.call, c.fixed].join('\n');
  if (all.length > LIMITS.maxCaseChars) problems.push('case: too long');
  if (/^(===|---) /m.test(all)) problems.push('case: no line may start with "=== " or "--- "');
  if (!/^[\x20-\x7e\n]*$/.test(all)) problems.push('case: only plain ASCII without tabs');
  if (/https?:|@[a-z0-9-]+\.[a-z]|copyright|license/i.test(all)) {
    problems.push('case: no links, addresses or license texts');
  }
  if (problems.length > 0) return problems;

  let parsed: ExtendedCase;
  try {
    parsed = parseCases(caseBlock(proposal, failure, 'l-new'))[0] as ExtendedCase;
  } catch (e) {
    return [`case: ${(e as Error).message}`];
  }
  if (publicCases.some((p) => squeeze(p.code) === squeeze(parsed.code) || p.call === parsed.call)) {
    problems.push('case: the quality set already has it');
  }
  const original = publicCases.find((p) => p.id === failure.publicCaseId);
  if (original) {
    const used = tablesOf(original.call);
    if ([...tablesOf(parsed.call)].some((t) => used.has(t))) {
      problems.push('case: it must be rewritten, with other tables than the original');
    }
  }

  const source = sourceOf(parsed);
  if (syntaxError(parsed.file, source) !== null) return [...problems, 'case: it does not parse'];
  if (hasSecretLiteral(parsed.file, source))
    problems.push('case: it holds what looks like a secret');
  const assessed = assessSqli(findingAt(parsed, source), source, 30);
  if (!('context' in assessed)) {
    return [
      ...problems,
      `case: the engine never sends it to a model (${assessed.facts.code}: ${assessed.facts.detail})`,
    ];
  }
  const { context } = assessed;
  const { plan } = assessed.facts;
  if (context.request.call !== parsed.call) problems.push('case: "call" is not the flagged call');
  if (context.caseClass !== failure.caseClass) {
    problems.push(
      `case: its class is ${context.caseClass}, and the failure is ${failure.caseClass}`,
    );
  }
  if (parsed.fixed !== undefined && context.request.call === parsed.call) {
    const answer = context.request.region.code.replace(parsed.call, () => parsed.fixed as string);
    const patched = applyProposal(source, source, plan, answer);
    const verdict = checkParameterization(
      parsed.file,
      source,
      patched,
      plan.callRange.start,
      parsed.driver,
    );
    if (!verdict.ok) problems.push(`case: "fixed" does not pass V4 (${verdict.reason})`);
    else if (!precheckSqliProposal(context, answer).ok) {
      problems.push('case: "fixed" does not pass the pre-check');
    }
  }
  return problems;
}

export class ShapeError extends Error {}

/** Fails unless `value` has exactly the shape of the answer the agent was asked for. */
export function assertProposal(value: unknown): Proposal {
  const { case: c, rule } = (value ?? {}) as { case?: unknown; rule?: unknown };
  const strings = (o: unknown, keys: readonly string[]) =>
    typeof o === 'object' &&
    o !== null &&
    Object.keys(o).sort().join() === [...keys].sort().join() &&
    Object.values(o).every((v) => typeof v === 'string');
  if (
    !strings(c, PROPOSAL_FORMAT.properties.case.required) ||
    !strings(rule, PROPOSAL_FORMAT.properties.rule.required)
  ) {
    throw new ShapeError('The proposal does not have the expected shape.');
  }
  return { case: c, rule } as Proposal;
}
