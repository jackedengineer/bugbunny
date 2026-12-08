import type { TokenUsage } from "./types.ts";

/**
 * Money as whole billionths of a dollar. Every published price is a whole
 * number of nano-dollars per token, so costs are exact integers and adding
 * them up never leaves floating-point dust.
 */
export type NanoUsd = number & { readonly __brand: "NanoUsd" };

const NANO_PER_USD = 1_000_000_000;

function isWholeAmount(value: number): value is NanoUsd {
  return Number.isSafeInteger(value) && value >= 0;
}

export function nanoUsd(value: number): NanoUsd {
  if (!isWholeAmount(value)) {
    throw new RangeError(`not a whole, non-negative amount of nano-dollars: ${value}`);
  }
  return value;
}

export function usdToNano(usd: number): NanoUsd {
  return nanoUsd(Math.round(usd * NANO_PER_USD));
}

export function nanoToUsd(amount: NanoUsd): number {
  return amount / NANO_PER_USD;
}

/** What one token of each kind costs, in nano-dollars. */
export interface RateCard {
  inputPerToken: number;
  /** Input the provider already had cached. */
  cacheReadPerToken: number;
  /** Input the provider stored for five minutes. Dearer than not caching. */
  cacheWritePerToken: number;
  outputPerToken: number;
}

export interface ModelPrice {
  standard: RateCard;
  /** Some models charge every token of a call more once the prompt passes a size. */
  largePrompt?: { overPromptTokens: number; card: RateCard };
}

/**
 * A rate card from prices as they are published: dollars per million tokens.
 * One dollar per million tokens is 1,000 nano-dollars per token.
 */
function perMillion(usd: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}): RateCard {
  const perToken = (dollarsPerMillion: number): number => {
    const nano = dollarsPerMillion * 1_000;
    if (Math.abs(nano - Math.round(nano)) > 1e-6) {
      throw new RangeError(`$${dollarsPerMillion} per million tokens is not whole nano-dollars`);
    }
    return Math.round(nano);
  };
  return {
    inputPerToken: perToken(usd.input),
    cacheReadPerToken: perToken(usd.cacheRead),
    cacheWritePerToken: perToken(usd.cacheWrite),
    outputPerToken: perToken(usd.output),
  };
}

/** When the prices below were read from Anthropic's published reference. */
export const PRICES_AS_OF = "2026-11-03";

/**
 * Cache reads are 0.05 times the input price on Claude Opus 5.5 and Claude
 * Sonnet 5.5, and 0.1 times on Claude Haiku 5.5. A five-minute cache write is
 * 1.25 times the input price on all three.
 */
export const PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-opus-5-5": {
    standard: perMillion({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }),
  },
  "claude-sonnet-5-5": {
    standard: perMillion({ input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }),
  },
  "claude-haiku-5-5": {
    standard: perMillion({ input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 }),
    largePrompt: {
      overPromptTokens: 100_000,
      card: perMillion({ input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }),
    },
  },
};

/** The price of a model, or undefined when it has none and so must not be called. */
export function priceOf(
  model: string,
  prices: Readonly<Record<string, ModelPrice>> = PRICES,
): ModelPrice | undefined {
  return Object.hasOwn(prices, model) ? prices[model] : undefined;
}

/** Everything that was sent: the size of the prompt, whichever way each token was billed. */
export function promptTokens(usage: TokenUsage): number {
  return usage.uncachedInputTokens + usage.cacheReadInputTokens + usage.cacheWriteInputTokens;
}

function cardFor(price: ModelPrice, prompt: number): RateCard {
  return price.largePrompt && prompt > price.largePrompt.overPromptTokens
    ? price.largePrompt.card
    : price.standard;
}

/**
 * What a call cost, from what the provider says it used. Each kind of token
 * has its own rate: reading from the cache is cheap, writing to it costs more
 * than not caching at all.
 */
export function costOf(usage: TokenUsage, price: ModelPrice): NanoUsd {
  const card = cardFor(price, promptTokens(usage));
  return nanoUsd(
    usage.uncachedInputTokens * card.inputPerToken +
      usage.cacheReadInputTokens * card.cacheReadPerToken +
      usage.cacheWriteInputTokens * card.cacheWritePerToken +
      usage.outputTokens * card.outputPerToken,
  );
}
