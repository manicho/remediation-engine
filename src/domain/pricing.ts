import type { ProviderUsage } from './agent.ts';

/** USD per million tokens. Versioned with the engine (docs §25.1, checked 2026-12-23). */
export interface ModelPrice {
  readonly input: number;
  readonly output: number;
  readonly cacheWrite: number;
  readonly cacheRead: number;
  /** Prices for requests whose prompt exceeds `threshold` tokens. */
  readonly longContext?: { readonly threshold: number } & Omit<ModelPrice, 'longContext'>;
}

export const PRICE_TABLE_DATE = '2026-12-23';

export const PRICE_TABLE: Readonly<Record<string, ModelPrice>> = {
  'claude-opus-5-6': { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  'claude-sonnet-5-6': { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  'claude-haiku-5-5': {
    input: 0.1,
    output: 0.5,
    cacheWrite: 0.125,
    cacheRead: 0.01,
    longContext: {
      threshold: 100_000,
      input: 0.5,
      output: 2.5,
      cacheWrite: 0.625,
      cacheRead: 0.05,
    },
  },
};

/** A model missing from the table is priced at the highest listed rates, never at zero. */
const UNKNOWN: ModelPrice = { input: 10, output: 50, cacheWrite: 12.5, cacheRead: 1 };

export interface TokenCounts {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens?: number;
  readonly cacheCreationInputTokens?: number;
}

export function priceUsage(model: string, tokens: TokenCounts): ProviderUsage {
  const listed = PRICE_TABLE[model] ?? UNKNOWN;
  const read = tokens.cacheReadInputTokens ?? 0;
  const write = tokens.cacheCreationInputTokens ?? 0;
  const long = listed.longContext;
  const price = long && tokens.inputTokens + read + write > long.threshold ? long : listed;
  const usd =
    (tokens.inputTokens * price.input +
      tokens.outputTokens * price.output +
      write * price.cacheWrite +
      read * price.cacheRead) /
    1_000_000;
  return {
    inputTokens: tokens.inputTokens,
    outputTokens: tokens.outputTokens,
    ...(read > 0 ? { cacheReadInputTokens: read } : {}),
    ...(write > 0 ? { cacheCreationInputTokens: write } : {}),
    estimatedCostUsd: usd,
  };
}

export function addUsage(a: ProviderUsage, b: ProviderUsage): ProviderUsage {
  const read = (a.cacheReadInputTokens ?? 0) + (b.cacheReadInputTokens ?? 0);
  const write = (a.cacheCreationInputTokens ?? 0) + (b.cacheCreationInputTokens ?? 0);
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(read > 0 ? { cacheReadInputTokens: read } : {}),
    ...(write > 0 ? { cacheCreationInputTokens: write } : {}),
    estimatedCostUsd: a.estimatedCostUsd + b.estimatedCostUsd,
  };
}

export const NO_USAGE: ProviderUsage = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
