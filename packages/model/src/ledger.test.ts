import { UsageRecord } from "@bugbunny/shared";
import { describe, expect, it } from "vitest";
import { createLedger } from "./ledger.ts";
import { usdToNano } from "./prices.ts";
import type { TokenUsage } from "./types.ts";

function tokens(overrides: Partial<TokenUsage> = {}): TokenUsage {
  return {
    uncachedInputTokens: 100,
    cacheReadInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 10,
    ...overrides,
  };
}

const call = (stage: string, tier: string, model: string, usage: TokenUsage, costUsd: number) => ({
  stage,
  tier,
  model,
  usage,
  cost: usdToNano(costUsd),
});

describe("the usage ledger", () => {
  it("is empty before any call", () => {
    expect(createLedger().records()).toEqual([]);
  });

  it("reports the input total with the parts of it that were read from and written to the cache", () => {
    const ledger = createLedger();

    ledger.record(
      call(
        "finder:logic",
        "mid",
        "claude-sonnet-5-5",
        tokens({
          uncachedInputTokens: 1_000,
          cacheReadInputTokens: 6_000,
          cacheWriteInputTokens: 500,
          outputTokens: 300,
        }),
        0.0069,
      ),
    );

    expect(ledger.records()).toEqual([
      {
        stage: "finder:logic",
        tier: "mid",
        model: "claude-sonnet-5-5",
        calls: 1,
        inputTokens: 7_500,
        cachedInputTokens: 6_000,
        cacheWriteInputTokens: 500,
        outputTokens: 300,
        costUsd: 0.0069,
      },
    ]);
  });

  it("keeps one record per stage, tier and model, in the order each first appeared", () => {
    const ledger = createLedger();
    ledger.record(call("finder:logic", "mid", "claude-sonnet-5-5", tokens(), 0.001));
    ledger.record(call("verifier", "top", "claude-opus-5-5", tokens(), 0.002));
    ledger.record(call("finder:logic", "mid", "claude-sonnet-5-5", tokens(), 0.001));
    // The same stage on another tier, and the same tier on another model, are separate lines.
    ledger.record(call("finder:logic", "top", "claude-opus-5-5", tokens(), 0.004));
    ledger.record(call("finder:logic", "mid", "claude-opus-5-5", tokens(), 0.004));

    expect(ledger.records().map((r) => [r.stage, r.tier, r.model, r.calls])).toEqual([
      ["finder:logic", "mid", "claude-sonnet-5-5", 2],
      ["verifier", "top", "claude-opus-5-5", 1],
      ["finder:logic", "top", "claude-opus-5-5", 1],
      ["finder:logic", "mid", "claude-opus-5-5", 1],
    ]);
  });

  it("adds up to the calls it was given, with money exact", () => {
    const ledger = createLedger();
    // Three calls of $0.0001: exactly $0.0003, where adding the dollars as
    // floating-point numbers would not be.
    for (let i = 0; i < 3; i++) {
      ledger.record(
        call(
          "triage",
          "small",
          "claude-haiku-5-5",
          tokens({ uncachedInputTokens: 900, cacheReadInputTokens: 100, outputTokens: 7 }),
          0.0001,
        ),
      );
    }

    expect(ledger.records()).toEqual([
      {
        stage: "triage",
        tier: "small",
        model: "claude-haiku-5-5",
        calls: 3,
        inputTokens: 3_000,
        cachedInputTokens: 300,
        cacheWriteInputTokens: 0,
        outputTokens: 21,
        costUsd: 0.0003,
      },
    ]);
  });

  it("produces records the shared contract accepts", () => {
    const ledger = createLedger();
    ledger.record(
      call("verifier", "top", "claude-opus-5-5", tokens({ cacheWriteInputTokens: 50 }), 0.01),
    );

    for (const record of ledger.records()) {
      expect(UsageRecord.parse(record)).toEqual(record);
    }
  });

  it("hands out copies, so a caller cannot change the books", () => {
    const ledger = createLedger();
    ledger.record(call("verifier", "top", "claude-opus-5-5", tokens(), 0.01));

    const [first] = ledger.records();
    if (first) first.calls = 99;

    expect(ledger.records()[0]?.calls).toBe(1);
  });
});
