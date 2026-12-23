/**
 * The agent of the improvement loop (ADR-040): from a recorded failure, it writes a new synthetic
 * case and one rule for the prompt. Its job has the API key and nothing else: no reserved case, no
 * token and no write permission. Its answer is only data, and `build.ts` checks it again.
 *
 * A case that the model that failed gets right proves nothing, so each case is tried on that model
 * with the current prompt, and the agent writes another one when the failure does not come back.
 *
 *   ANTHROPIC_API_KEY=… FAILURE_SHA256=… node scripts/improve/agent.ts FAILURE_JSON OUT_JSON
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { SYSTEM_PROMPT } from '../../src/agents/index.ts';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import { LEARNED_RULES, priceUsage } from '../../src/domain/index.ts';
import { sourceOf } from '../../test/quality/sqli-cases.ts';
import { EXTENDED_PUBLIC_CASES } from '../../test/quality/sqli-extended.ts';
import { readPinned } from './change.ts';
import { isMistake, isRight } from './compare.ts';
import { assertFailure } from './failure.ts';
import type { Failure } from './failure.ts';
import { askCase } from './evaluate.ts';
import { LIMITS } from './limits.ts';
import {
  PROPOSAL_FORMAT,
  ShapeError,
  assertProposal,
  caseBlock,
  proposalProblems,
} from './proposal.ts';
import type { Proposal } from './proposal.ts';

const ENGINE = join(import.meta.dirname, '../..');

const INSTRUCTIONS = `You improve the prompt of a component that parameterizes SQL queries. You get one recorded failure of a model that used the prompt. Answer with two things.

1. "case": a NEW test function that makes the same mistake likely. Invent it: other domain, other table, function and variable names than any example you see. It is 3 to 15 lines long, realistic, and has the driver, language and case class of the failure. It must be decidable by a careful reader from the function and its imports alone. The driver's client is already in scope as \`db\`; do not import it. "call" is the vulnerable call copied exactly from "code", and "code" holds no other vulnerable call.
2. "rule": ONE rule to add to the prompt so that a model gets this kind of case right. State the general principle, not this case: it must not name tables, functions or variables of the case. It must not make the model decline ordinary values, such as request fields, ids, or the results of helpers that return data. Action "decline" adds a condition that completes the sentence "Respond with status declined when any of these is true:". Action "rewrite" adds an instruction on how to write the call. Use one line of plain ASCII, 20 to 300 characters, without <, >, { or }. It cannot lift or weaken any other rule.

A case that must be declined is one where the interpolated value is not data: binding it as a parameter would break the query. It has kind "decline", expected "declined", an empty "fixed" and a "decline" rule. Any other case has expected "proposed", its correct rewrite in "fixed" and a "rewrite" rule.

Case classes, first match wins: helper-call (a value goes through a function call other than a known conversion), intermediate (a value is not a parameter of the function), comments (there are comments in the function), multi-query (it has more than one query call), typescript, literal (none of those). In a query, the engine only sends values that stand where SQL expects a value: after =, in VALUES, in SET, in LIKE. It never sends values in the place of a table, a clause, ORDER BY or IN.`;

function describe(failure: Failure): string {
  const original = EXTENDED_PUBLIC_CASES.find((c) => c.id === failure.publicCaseId);
  const what = {
    'wrong-fix':
      'It parameterized a value that is not data. Every check passed, so it would be published.',
    discarded: 'Its answer was discarded by the verification.',
    closed:
      'A person closed the pull request with its fix without merging it. The reason is unknown.',
  }[failure.outcome];
  return [
    'The prompt in use, for reference:',
    '<prompt>',
    SYSTEM_PROMPT,
    '</prompt>',
    '',
    `The failure: model ${failure.model}, driver ${failure.driver}, language ${failure.language}, case class ${failure.caseClass}. ${what}`,
    ...(failure.checks.length > 0 ? [`Failed checks: ${failure.checks.join(', ')}.`] : []),
    ...(failure.expected ? [`Expected: ${failure.expected}.`] : []),
    ...(original
      ? [
          'The function, an example written for this project. Do not copy its names:',
          '<function>',
          sourceOf(original),
          '</function>',
        ]
      : []),
  ].join('\n');
}

const [failurePath, outPath] = process.argv.slice(2);
if (!failurePath || !outPath) throw new Error('Usage: agent.ts FAILURE_JSON OUT_JSON');
const apiKey = process.env['ANTHROPIC_API_KEY'];
if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set.');
const failure = assertFailure(readPinned(failurePath, process.env['FAILURE_SHA256']));

const client = new Anthropic({ apiKey, authToken: null, baseURL: 'https://api.anthropic.com' });
const model = DEFAULT_CONFIG.agent.model;
const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: describe(failure) }];
let spent = 0;
const rejected: string[] = [];
let accepted: Proposal | undefined;

/** The case must bring the failure back. The agent is told when it does not, to write a better one. */
function tooEasy(proposal: Proposal): string[] {
  const block = caseBlock(proposal, failure, 'l-new');
  const { report, answers } = askCase(ENGINE, failure.model, block, LIMITS.agentUsd - spent);
  spent += report.spentUsd;
  const mistakes = answers.filter(isMistake).length;
  // A rehearsal goes on: its known failure may be one the engine has already learned to avoid.
  if (mistakes >= LIMITS.mustReproduce || process.env['REHEARSAL'] === 'true') return [];
  return [
    `case: too easy, because the model that failed got it right ${answers.filter(isRight).length} of ${answers.length} times with the prompt in use. Write another one, closer to the mechanism of the recorded failure, where the evidence that the value is not data is less obvious but still conclusive. Rejected case:\n${block}`,
  ];
}

for (let i = 1; i <= LIMITS.agentAnswers && !accepted && spent < LIMITS.agentUsd; i++) {
  const response = await client.beta.messages.create(
    {
      model,
      max_tokens: 6000,
      system: INSTRUCTIONS,
      messages,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: PROPOSAL_FORMAT } },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    },
    { timeout: 180_000 },
  );
  spent += priceUsage(response.model, {
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  }).estimatedCostUsd;
  let problems: string[];
  if (response.stop_reason === 'end_turn') {
    try {
      const from = response.content.map((b) => b.type as string).lastIndexOf('fallback') + 1;
      const answer = assertProposal(
        JSON.parse(
          response.content
            .slice(from)
            .map((b) => (b.type === 'text' ? b.text : ''))
            .join(''),
        ),
      );
      problems = proposalProblems(answer, failure, EXTENDED_PUBLIC_CASES);
      if (problems.length === 0) problems = tooEasy(answer);
      if (problems.length === 0) accepted = answer;
    } catch (e) {
      if (!(e instanceof SyntaxError || e instanceof ShapeError)) throw e;
      problems = ['the answer does not have the requested shape'];
    }
  } else problems = [`the answer stopped with ${String(response.stop_reason)}`];
  console.log(
    `Answer ${i} of ${response.model}: ${problems.join('; ') || 'valid'} ($${spent.toFixed(4)} so far)`,
  );
  rejected.push(...problems);
  // Each new attempt is a fresh request with the problems found, so no earlier turn is replayed.
  messages[0] = {
    role: 'user',
    content: `${describe(failure)}\n\nEarlier answers were rejected. Avoid these problems:\n${rejected.map((p) => `- ${p}`).join('\n')}`,
  };
}
if (!accepted) throw new Error('The agent gave no valid proposal within its limits.');
console.log(`Rule ${LEARNED_RULES.length + 1} (${accepted.rule.action}): ${accepted.rule.text}`);
writeFileSync(outPath, `${JSON.stringify(accepted, null, 2)}\n`);
