import { describe, expect, it } from "vitest";
import { costOf, nanoToUsd, PRICES, priceOf, usdToNano } from "./prices.ts";
import type { TokenUsage } from "./types.ts";

function usage(overrides: Partial<TokenUsage>): TokenUsage {
  return {
    uncachedInputTokens: 0,
    cacheReadInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    ...overrides,
  };
}

function priced(model: string) {
  const price = priceOf(model);
  if (!price) throw new Error(`no price for ${model}`);
  return price;
}

/** The cost of a call in dollars, for comparing with figures worked out by hand. */
const dollars = (model: string, used: Partial<TokenUsage>) =>
  nanoToUsd(costOf(usage(used), priced(model)));

describe("the cost of a call", () => {
  // Each expected figure is worked out from the published price per million
  // tokens, not from the code under test.

  it("prices Claude Opus 5.5: $4 in, $20 out, $0.20 cache read, $5 cache write", () => {
    // 10,000 x $4/M = $0.04; 50,000 x $0.20/M = $0.01; 2,000 x $5/M = $0.01; 1,500 x $20/M = $0.03
    expect(
      dollars("claude-opus-5-5", {
        uncachedInputTokens: 10_000,
        cacheReadInputTokens: 50_000,
        cacheWriteInputTokens: 2_000,
        outputTokens: 1_500,
      }),
    ).toBe(0.09);
  });

  it("prices Claude Sonnet 5.5: $2 in, $10 out, $0.10 cache read, $2.50 cache write", () => {
    // 20,000 x $2/M = $0.04; 100,000 x $0.10/M = $0.01; 4,000 x $2.50/M = $0.01; 3,000 x $10/M = $0.03
    expect(
      dollars("claude-sonnet-5-5", {
        uncachedInputTokens: 20_000,
        cacheReadInputTokens: 100_000,
        cacheWriteInputTokens: 4_000,
        outputTokens: 3_000,
      }),
    ).toBe(0.09);
  });

  it("prices Claude Haiku 5.5 on its low card: $0.10 in, $0.50 out, $0.01 cache read, $0.125 cache write", () => {
    // 50,000 x $0.10/M = $0.005; 40,000 x $0.01/M = $0.0004; 8,000 x $0.125/M = $0.001; 2,000 x $0.50/M = $0.001
    expect(
      dollars("claude-haiku-5-5", {
        uncachedInputTokens: 50_000,
        cacheReadInputTokens: 40_000,
        cacheWriteInputTokens: 8_000,
        outputTokens: 2_000,
      }),
    ).toBe(0.0074);
  });

  it("prices each kind of token at its own rate", () => {
    const each = (used: Partial<TokenUsage>) => dollars("claude-opus-5-5", used);

    expect(each({ uncachedInputTokens: 1_000_000 })).toBe(4);
    expect(each({ cacheReadInputTokens: 1_000_000 })).toBe(0.2);
    expect(each({ cacheWriteInputTokens: 1_000_000 })).toBe(5);
    expect(each({ outputTokens: 1_000_000 })).toBe(20);
    expect(each({})).toBe(0);
  });
});

describe("Claude Haiku 5.5's two rate cards", () => {
  it("uses the low card for a prompt of exactly 100,000 tokens", () => {
    // 100,000 x $0.10/M = $0.01; 1,000 x $0.50/M = $0.0005
    expect(dollars("claude-haiku-5-5", { uncachedInputTokens: 100_000, outputTokens: 1_000 })).toBe(
      0.0105,
    );
  });

  it("uses the high card, for input and output alike, one token over", () => {
    // 100,001 x $0.50/M = $0.0500005; 1,000 x $2.50/M = $0.0025
    expect(dollars("claude-haiku-5-5", { uncachedInputTokens: 100_001, outputTokens: 1_000 })).toBe(
      0.0525005,
    );
  });

  it("counts cached tokens towards the size of the prompt", () => {
    // 60,000 + 50,000 = 110,000 tokens of prompt, so the high card applies:
    // 60,000 x $0.50/M = $0.03; 50,000 x $0.05/M = $0.0025
    expect(
      dollars("claude-haiku-5-5", { uncachedInputTokens: 60_000, cacheReadInputTokens: 50_000 }),
    ).toBe(0.0325);
  });

  it("does not count the answer towards the size of the prompt", () => {
    // 90,000 x $0.10/M = $0.009; 50,000 x $0.50/M = $0.025
    expect(dollars("claude-haiku-5-5", { uncachedInputTokens: 90_000, outputTokens: 50_000 })).toBe(
      0.034,
    );
  });
});

describe("money", () => {
  it("is counted in whole billionths of a dollar, so sums carry no rounding dust", () => {
    const tenth = costOf(usage({ uncachedInputTokens: 25 }), priced("claude-opus-5-5"));
    let total = 0;
    for (let i = 0; i < 3; i++) total += tenth;

    // 25 tokens at $4/M is exactly $0.0001. Three of them are exactly $0.0003,
    // where 0.0001 + 0.0001 + 0.0001 in floating point is not.
    expect(Number.isInteger(tenth)).toBe(true);
    expect(nanoToUsd(usdToNano(nanoToUsd(usdToNano(0.0003))))).toBe(0.0003);
    expect(total).toBe(usdToNano(0.0003));
  });

  it("has a price for every model the default configuration uses, and no others it does not know", () => {
    expect(Object.keys(PRICES).sort()).toEqual([
      "claude-haiku-5-5",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
    ]);
    expect(priceOf("claude-opus-9")).toBeUndefined();
    expect(priceOf("constructor")).toBeUndefined();
  });
});
