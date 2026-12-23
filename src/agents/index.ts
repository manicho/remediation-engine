/**
 * Agent Provider port and its Anthropic adapter (docs §15).
 *
 * Public API of the `agents` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'agents' as const;

export { AgentError } from './provider.ts';
export type { AgentFailure, AgentProvider } from './provider.ts';
export { AnthropicProvider } from './anthropic.ts';
export type { AnthropicProviderOptions } from './anthropic.ts';
export { PROPOSAL_SCHEMA, SYSTEM_PROMPT, systemPrompt, userMessage } from './prompt.ts';
