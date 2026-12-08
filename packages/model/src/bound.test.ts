import { describe, expect, it } from "vitest";
import { z } from "zod";
import { type BoundedRequest, inputTokenBound, OVERHEAD, worstCaseCost } from "./bound.ts";
import { costOf, type ModelPrice, nanoToUsd, PRICES, priceOf } from "./prices.ts";
import type { TokenUsage } from "./types.ts";

function request(overrides: Partial<BoundedRequest> = {}): BoundedRequest {
  return {
    system: "",
    messages: [],
    tools: [],
    output: null,
    maxOutputTokens: 0,
    cache: "off",
    ...overrides,
  };
}

function priced(model: string): ModelPrice {
  const price = priceOf(model);
  if (!price) throw new Error(`no price for ${model}`);
  return price;
}

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

describe("the most input tokens a request could be", () => {
  it("is the fixed overhead for a request with nothing in it", () => {
    expect(inputTokenBound(request())).toBe(OVERHEAD.request);
  });

  it("counts every byte of the system prompt as a token", () => {
    const system = "You review code. ".repeat(100);

    expect(inputTokenBound(request({ system }))).toBe(OVERHEAD.request + bytes(system));
  });

  it("counts bytes, not characters, so text in any script is covered", () => {
    // Four characters, twelve bytes. A tokenizer can split to single bytes.
    expect(inputTokenBound(request({ system: "日本語文" }))).toBe(OVERHEAD.request + 12);
    // One character, four bytes.
    expect(inputTokenBound(request({ system: "😀" }))).toBe(OVERHEAD.request + 4);
  });

  it("counts every kind of block in the conversation, and an allowance for each turn", () => {
    const bound = inputTokenBound(
      request({
        messages: [
          { role: "user", content: [{ kind: "text", text: "Review src/a.ts" }] },
          {
            role: "assistant",
            content: [
              {
                kind: "opaque",
                provider: "anthropic",
                data: { type: "thinking", signature: "c2ln" },
              },
              { kind: "tool-call", id: "call_1", name: "read_file", input: { path: "src/a.ts" } },
            ],
          },
          {
            role: "user",
            content: [
              {
                kind: "tool-result",
                toolCallId: "call_1",
                content: "export const a = 1;",
                isError: false,
              },
            ],
          },
        ],
      }),
    );

    const expected =
      OVERHEAD.request +
      3 * OVERHEAD.perMessage +
      4 * OVERHEAD.perBlock +
      bytes("Review src/a.ts") +
      bytes(JSON.stringify({ type: "thinking", signature: "c2ln" })) +
      bytes("call_1") +
      bytes("read_file") +
      bytes(JSON.stringify({ path: "src/a.ts" })) +
      bytes("call_1") +
      bytes("export const a = 1;");
    expect(bound).toBe(expected);
  });

  it("counts tool definitions and the output schema twice over, since their layout is the provider's", () => {
    const input = z.object({ path: z.string() });
    const output = z.object({ verdict: z.enum(["confirmed", "refuted"]) });
    const tool = { name: "read_file", description: "Read one file.", input };

    const withTool = inputTokenBound(request({ tools: [tool] }));
    const withOutput = inputTokenBound(request({ output }));

    expect(withTool).toBe(
      OVERHEAD.request +
        OVERHEAD.tools +
        OVERHEAD.perTool +
        bytes("read_file") +
        bytes("Read one file.") +
        2 * bytes(JSON.stringify(z.toJSONSchema(input))),
    );
    expect(withOutput).toBe(
      OVERHEAD.request + OVERHEAD.output + 2 * bytes(JSON.stringify(z.toJSONSchema(output))),
    );
  });

  it("never gets smaller when something is added to a request", () => {
    const base = request({
      system: "s",
      messages: [{ role: "user", content: [{ kind: "text", text: "u" }] }],
    });
    const more = request({
      system: "s!",
      messages: [...base.messages, { role: "assistant", content: [{ kind: "text", text: "" }] }],
    });

    expect(inputTokenBound(more)).toBeGreaterThan(inputTokenBound(base));
  });
});

describe("the most a call could cost", () => {
  const opus = priced("claude-opus-5-5");
  const haiku = priced("claude-haiku-5-5");
  const system = "x".repeat(10_000);
  const tokens = OVERHEAD.request + 10_000;

  it("is every possible input token at the input price plus the whole output allowance", () => {
    // Claude Opus 5.5: $4 per million in, $20 per million out.
    const bound = worstCaseCost(request({ system, maxOutputTokens: 2_000 }), opus);

    expect(nanoToUsd(bound)).toBeCloseTo((tokens * 4 + 2_000 * 20) / 1_000_000, 12);
  });

  it("uses the cache-write price for input when caching is on, since all of it may be written", () => {
    // A five-minute cache write on Claude Opus 5.5 is $5 per million.
    for (const cache of ["prefix", "conversation"] as const) {
      const bound = worstCaseCost(request({ system, cache, maxOutputTokens: 0 }), opus);

      expect(nanoToUsd(bound)).toBeCloseTo((tokens * 5) / 1_000_000, 12);
    }
  });

  it("stays on Claude Haiku 5.5's low card while the request cannot pass 100,000 tokens", () => {
    const small = request({ system: "x".repeat(50_000), maxOutputTokens: 1_000 });

    // $0.10 per million in, $0.50 per million out.
    expect(nanoToUsd(worstCaseCost(small, haiku))).toBeCloseTo(
      ((OVERHEAD.request + 50_000) * 0.1 + 1_000 * 0.5) / 1_000_000,
      12,
    );
  });

  it("moves to the high card, for output too, once the request could pass 100,000 tokens", () => {
    const large = request({ system: "x".repeat(100_000), maxOutputTokens: 1_000 });

    // $0.50 per million in, $2.50 per million out.
    expect(nanoToUsd(worstCaseCost(large, haiku))).toBeCloseTo(
      ((OVERHEAD.request + 100_000) * 0.5 + 1_000 * 2.5) / 1_000_000,
      12,
    );
  });
});

describe("the bound against everything a call could use", () => {
  /** A small repeatable generator, so a failure can be reproduced from its seed. */
  function generator(seed: number): (below: number) => number {
    let state = seed;
    return (below) => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state % below;
    };
  }

  it.each([1, 7, 2026])(
    "is never below the real cost, for any model, cache mode and split of tokens (seed %i)",
    (seed) => {
      const next = generator(seed);
      const models = Object.keys(PRICES);
      const modes = ["off", "prefix", "conversation"] as const;

      for (let round = 0; round < 3_000; round++) {
        const price = priced(models[next(models.length)] ?? "");
        const cache = modes[next(modes.length)] ?? "off";
        // Sizes chosen to land on both sides of the 100,000-token rate-card line.
        const bounded = request({
          system: "x".repeat(next(4) === 0 ? 99_000 + next(2_000) : next(30_000)),
          maxOutputTokens: next(20_000),
          cache,
        });
        const limit = inputTokenBound(bounded);

        // Any usage the call could report: no more prompt than the bound, no
        // more output than the allowance, split between the three ways input
        // is billed. With caching off, nothing can be read from or written to it.
        const prompt = next(limit + 1);
        const read = cache === "off" ? 0 : next(prompt + 1);
        const write = cache === "off" ? 0 : next(prompt - read + 1);
        const used: TokenUsage = {
          uncachedInputTokens: prompt - read - write,
          cacheReadInputTokens: read,
          cacheWriteInputTokens: write,
          outputTokens: next(bounded.maxOutputTokens + 1),
        };

        // Random splits rarely land on the worst corner, so the corners are
        // tried every round: everything the bound allows, billed each way.
        const full = bounded.maxOutputTokens;
        const all = (how: Partial<TokenUsage>): TokenUsage => ({
          uncachedInputTokens: 0,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: full,
          ...how,
        });
        const corners = [used, all({ uncachedInputTokens: limit })];
        if (cache !== "off") {
          corners.push(all({ cacheWriteInputTokens: limit }), all({ cacheReadInputTokens: limit }));
        }

        const most = worstCaseCost(bounded, price);
        for (const usage of corners) {
          expect(costOf(usage, price), JSON.stringify({ cache, limit, usage })).toBeLessThanOrEqual(
            most,
          );
        }
      }
    },
  );

  it("is reached exactly by a call that uses everything, so it is not looser than it must be", () => {
    const opus = priced("claude-opus-5-5");
    const bounded = request({ system: "x".repeat(5_000), maxOutputTokens: 800, cache: "prefix" });

    const everything: TokenUsage = {
      uncachedInputTokens: 0,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: inputTokenBound(bounded),
      outputTokens: 800,
    };

    expect(costOf(everything, opus)).toBe(worstCaseCost(bounded, opus));
  });
});
