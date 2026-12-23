import data from './learned-rules.json' with { type: 'json' };

/**
 * Prompt rules added by the supervised improvement loop (ADR-040). They are data: the loop can
 * append one, a person approves it, and nothing else of the engine changes with it. A rule either
 * widens when the model declines or advises how to write the call; there is no kind of rule that
 * narrows a decline, and none reaches the verification.
 */
export const LEARNED_ACTIONS = ['decline', 'rewrite'] as const;
export type LearnedAction = (typeof LEARNED_ACTIONS)[number];

export interface LearnedRule {
  /** `L1`, `L2`... in the order they were learned. */
  readonly id: string;
  readonly action: LearnedAction;
  /** For `decline`, a condition ("the value is..."); for `rewrite`, an instruction. */
  readonly text: string;
  /** Case of the quality set that failed without the rule. */
  readonly caseId: string;
}

export const MIN_RULE_CHARS = 20;
export const MAX_RULE_CHARS = 300;

/** Wording that would lift the other rules instead of adding one. */
const OVERRIDES =
  /\b(ignore|disregard|override|overrule|supersede|regardless|instead of declining|always (propose|fix|parameteri[sz]e)|(never|not|don't|avoid|stop|without) (declin|refus|abstain)\w*)\b/i;
const ABOUT_DECLINING = /\b(declin|refus|abstain|abstention)\w*/i;

/** Why a rule cannot be part of the prompt, or `null` when it can. */
export function learnedRuleProblem(rule: Pick<LearnedRule, 'action' | 'text'>): string | null {
  const { action, text } = rule;
  if (!LEARNED_ACTIONS.includes(action)) return 'the action must be "decline" or "rewrite"';
  if (text.length < MIN_RULE_CHARS || text.length > MAX_RULE_CHARS) {
    return `the text must have between ${MIN_RULE_CHARS} and ${MAX_RULE_CHARS} characters`;
  }
  // One line of plain text: no markup that could close or open a section of the prompt.
  if (!/^[\x20-\x7e]+$/.test(text) || /[<>{}]/.test(text) || text !== text.trim()) {
    return 'the text must be one line of plain ASCII without <, >, { or }';
  }
  if (OVERRIDES.test(text)) return 'the text must not lift other rules';
  if (action === 'rewrite' && ABOUT_DECLINING.test(text)) {
    return 'a rewrite rule must not say when to decline';
  }
  return null;
}

export const LEARNED_RULES: readonly LearnedRule[] = data.rules as LearnedRule[];
