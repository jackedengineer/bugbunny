import { describe, expect, it } from "vitest";
import { z } from "zod";
import { inputTokenBound } from "./bound.ts";
import { type Budget, createBudget, unlimitedBudget } from "./budget.ts";
import { type CallEvent, createModelClient } from "./client.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import { nanoToUsd } from "./prices.ts";
import type { ProviderRequest, ProviderResponse } from "./provider.ts";
import {
  answer,
  createFakeProvider,
  failure,
  refusal,
  type Scripted,
  toolCalls,
  truncated,
} from "./testing/fake-provider.ts";
import type { AssistantMessage, ModelRequest, TokenUsage } from "./types.ts";

function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    stage: "finder:logic",
    tier: "mid",
    system: "You review code.",
    messages: [{ role: "user", content: [{ kind: "text", text: "Is this right?" }] }],
    maxOutputTokens: 1_000,
    ...overrides,
  };
}

/** A client over a scripted provider, with a clock that moves 25 ms each time it is read. */
function setup(script: readonly Scripted[] | Scripted, budget: Budget = unlimitedBudget()) {
  const fake = createFakeProvider(script);
  const events: CallEvent[] = [];
  let clock = Date.UTC(2026, 11, 8, 12, 0, 0);
  const client = createModelClient({
    providers: { anthropic: fake.provider },
    config: DEFAULT_CONFIG,
    budget,
    onCall: (event) => events.push(event),
    now: () => {
      clock += 25;
      return new Date(clock);
    },
  });
  return { client, fake, events, budget };
}

function remainingUsd(budget: Budget): number {
  const remaining = budget.remaining();
  if (remaining === null) throw new Error("this budget has no limit");
  return nanoToUsd(remaining);
}

const usage = (overrides: Partial<TokenUsage>): TokenUsage => ({
  uncachedInputTokens: 0,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 0,
  ...overrides,
});

describe("a call that completes", () => {
  it("returns the text the model answered with", async () => {
    const { client } = setup([answer("It is not: the loop stops one short.")]);

    const result = await client.call(request());

    expect(result).toMatchObject({
      kind: "completed",
      output: "It is not: the loop stops one short.",
      message: { role: "assistant" },
    });
  });

  it("sends the provider the model and effort its tier is configured with", async () => {
    const { client, fake } = setup([answer("ok"), answer("ok")]);

    await client.call(request({ tier: "small" }));
    await client.call(request({ tier: "top", maxOutputTokens: 4_000 }));

    expect(fake.requests.map((sent) => [sent.model, sent.effort, sent.maxOutputTokens])).toEqual([
      ["claude-haiku-5-5", "low", 1_000],
      ["claude-opus-5-5", "high", 4_000],
    ]);
    expect(fake.requests[0]).toMatchObject({
      system: "You review code.",
      messages: [{ role: "user", content: [{ kind: "text", text: "Is this right?" }] }],
      cache: "prefix",
      tools: [],
      output: null,
    });
  });

  it("reports what the call used, what it cost and how long it took", async () => {
    // Claude Sonnet 5.5: 1,000 x $2/M + 4,000 x $0.10/M + 200 x $2.50/M + 300 x $10/M
    //                  = $0.002 + $0.0004 + $0.0005 + $0.003 = $0.0059
    const used = usage({
      uncachedInputTokens: 1_000,
      cacheReadInputTokens: 4_000,
      cacheWriteInputTokens: 200,
      outputTokens: 300,
    });
    const { client } = setup([answer("ok", used)]);

    const result = await client.call(request());

    expect(result).toMatchObject({
      kind: "completed",
      usage: { ...used, model: "claude-sonnet-5-5", costUsd: 0.0059, durationMs: 25 },
    });
  });

  it("joins the text of an answer that came in several blocks", async () => {
    const message: AssistantMessage = {
      role: "assistant",
      content: [
        { kind: "opaque", provider: "anthropic", data: { type: "thinking" } },
        { kind: "text", text: "First. " },
        { kind: "text", text: "Second." },
      ],
    };
    const { client } = setup([{ kind: "message", stop: "end", message, usage: usage({}) }]);

    const result = await client.call(request());

    expect(result).toMatchObject({ kind: "completed", output: "First. Second." });
  });
});

describe("the other ways a call can end", () => {
  it("returns the tools the model asked for, and its whole message to send back", async () => {
    const calls = [
      { id: "call_1", name: "read_file", input: { path: "src/a.ts" } },
      { id: "call_2", name: "grep", input: { pattern: "TODO" } },
    ];
    const scripted = toolCalls(calls);
    const { client } = setup([scripted]);

    const result = await client.call(request());

    expect(result).toMatchObject({ kind: "tool-calls", calls });
    // The message is the provider's own, untouched, so that it can go back as it came.
    if (result.kind !== "tool-calls" || scripted.kind !== "message") throw new Error("unexpected");
    expect(result.message).toBe(scripted.message);
  });

  it("says when an answer was cut off at the output limit", async () => {
    const { client } = setup([truncated("The first problem is")]);

    const result = await client.call(request());

    expect(result.kind).toBe("truncated");
    // A cut-off answer has no `output` to mistake for a whole one.
    expect(result).not.toHaveProperty("output");
  });

  it.each([["cyber"], [null]])(
    "returns a refusal as a refusal, with category %s",
    async (category) => {
      const { client } = setup([refusal(category)]);

      const result = await client.call(request());

      expect(result).toMatchObject({ kind: "refused", category });
      expect(result).not.toHaveProperty("output");
    },
  );

  it.each([
    ["overloaded", true],
    ["rate-limited", true],
    ["connection", true],
    ["authentication", false],
    ["invalid-request", false],
    ["context-too-large", false],
  ] as const)(
    "returns a failure for %s and says whether trying again could help",
    async (reason, retryable) => {
      const { client } = setup([failure(reason, "what the provider said")]);

      const result = await client.call(request());

      expect(result).toEqual({
        kind: "failed",
        reason,
        retryable,
        message: "what the provider said",
        usage: null,
      });
    },
  );

  it("fails when the provider says tools were asked for but sent none", async () => {
    const { client } = setup([
      {
        kind: "message",
        stop: "tool-calls",
        message: { role: "assistant", content: [{ kind: "text", text: "Let me look." }] },
        usage: usage({ outputTokens: 5 }),
      },
    ]);

    const result = await client.call(request());

    expect(result).toMatchObject({ kind: "failed", reason: "unexpected-stop", retryable: false });
  });

  it("does not throw when a provider does", async () => {
    const { client, budget } = setup(
      [
        () => {
          throw new Error("adapter bug");
        },
      ],
      createBudget({ limitUsd: 1 }),
    );

    const result = await client.call(request());

    expect(result).toMatchObject({
      kind: "failed",
      reason: "internal",
      retryable: false,
      message: "adapter bug",
      usage: null,
    });
    // The money set aside for the call was given back.
    expect(remainingUsd(budget)).toBe(1);
  });

  it("does not send a call that was cancelled before it began", async () => {
    const controller = new AbortController();
    controller.abort();
    const { client, fake } = setup([answer("never sent")]);

    const result = await client.call(request({ signal: controller.signal }));

    expect(result).toMatchObject({ kind: "failed", reason: "aborted", retryable: false });
    expect(fake.requests).toHaveLength(0);
  });
});

describe("the budget in the call path", () => {
  it("does not send a call that could cost more than is left, and says what it needed", async () => {
    // One cent. The request below could cost more than that on Claude Opus 5.5:
    // 1,000 output tokens alone are $0.02.
    const { client, fake, budget } = setup(
      [answer("never sent")],
      createBudget({ limitUsd: 0.01 }),
    );

    const result = await client.call(request({ tier: "top" }));

    expect(fake.requests).toHaveLength(0);
    expect(result.kind).toBe("over-budget");
    if (result.kind !== "over-budget") throw new Error("unexpected");
    expect(result.neededUsd).toBeGreaterThan(0.02);
    expect(result.remainingUsd).toBe(0.01);
    expect(budget.spent()).toBe(0);
  });

  it("charges the budget what the call really cost, not what was set aside", async () => {
    // Claude Sonnet 5.5: 100 x $2/M + 20 x $10/M = $0.0002 + $0.0002 = $0.0004
    const { client, budget } = setup(
      [answer("ok", usage({ uncachedInputTokens: 100, outputTokens: 20 }))],
      createBudget({ limitUsd: 1 }),
    );

    await client.call(request());

    expect(nanoToUsd(budget.spent())).toBe(0.0004);
    expect(remainingUsd(budget)).toBe(0.9996);
  });

  it.each([
    ["refused", refusal("cyber", usage({ uncachedInputTokens: 500 }))],
    [
      "failed part-way",
      failure("overloaded", "dropped", usage({ uncachedInputTokens: 500, outputTokens: 40 })),
    ],
  ])("charges for a call that was %s after using tokens", async (_label, scripted) => {
    const { client, budget } = setup([scripted], createBudget({ limitUsd: 1 }));

    const result = await client.call(request());

    expect(budget.spent()).toBeGreaterThan(0);
    expect(client.usage()).toHaveLength(1);
    expect(result).toMatchObject({ usage: { model: "claude-sonnet-5-5" } });
    if (result.kind !== "refused" && result.kind !== "failed") throw new Error("unexpected");
    expect(nanoToUsd(budget.spent())).toBe(result.usage?.costUsd);
  });

  /** A model that uses every token it is allowed, billed the dearest way. */
  function greedy(sent: ProviderRequest): ProviderResponse {
    const all = inputTokenBound(sent);
    return answer(
      "x",
      sent.cache === "off"
        ? usage({ uncachedInputTokens: all, outputTokens: sent.maxOutputTokens })
        : usage({ cacheWriteInputTokens: all, outputTokens: sent.maxOutputTokens }),
    );
  }

  it.each(["off", "prefix", "conversation"] as const)(
    "never spends more than the limit, with thirty calls at once and caching %s",
    async (cache) => {
      const budget = createBudget({ limitUsd: 0.25 });
      const { client, fake } = setup(greedy, budget);

      const results = await Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          client.call(
            request({
              tier: (["small", "mid", "top"] as const)[i % 3] ?? "mid",
              system: "x".repeat(2_000 * (1 + (i % 4))),
              maxOutputTokens: 500 + 100 * (i % 5),
              cache,
            }),
          ),
        ),
      );

      const kinds = results.map((result) => result.kind);
      const sent = kinds.filter((kind) => kind === "completed").length;
      // Some calls ran, some were stopped, and none ended any other way.
      expect(sent).toBeGreaterThan(0);
      expect(kinds.filter((kind) => kind === "over-budget").length).toBe(30 - sent);
      expect(fake.requests).toHaveLength(sent);
      expect(nanoToUsd(budget.spent())).toBeLessThanOrEqual(0.25);
      // Every call used all it could, and none beat what was set aside for it.
      expect(budget.overrun()).toBe(0);
    },
  );

  it("cannot be made without a budget", () => {
    const fake = createFakeProvider([]);

    expect(() =>
      // @ts-expect-error a client must be told its limit, or told there is none
      createModelClient({ providers: { anthropic: fake.provider }, config: DEFAULT_CONFIG }),
    ).toThrow(/budget/);
  });
});

describe("what a client reports", () => {
  it("keeps a usage record per stage, tier and model that adds up to the calls made", async () => {
    const used = usage({
      uncachedInputTokens: 1_000,
      cacheReadInputTokens: 3_000,
      outputTokens: 100,
    });
    const { client } = setup([answer("a", used), answer("b", used), answer("c", used)]);

    await client.call(request({ stage: "finder:logic" }));
    await client.call(request({ stage: "finder:logic" }));
    await client.call(request({ stage: "verifier", tier: "top" }));

    // Sonnet: 1,000 x $2/M + 3,000 x $0.10/M + 100 x $10/M = $0.0033, twice.
    // Opus:   1,000 x $4/M + 3,000 x $0.20/M + 100 x $20/M = $0.0066.
    expect(client.usage()).toEqual([
      {
        stage: "finder:logic",
        tier: "mid",
        model: "claude-sonnet-5-5",
        calls: 2,
        inputTokens: 8_000,
        cachedInputTokens: 6_000,
        cacheWriteInputTokens: 0,
        outputTokens: 200,
        costUsd: 0.0066,
      },
      {
        stage: "verifier",
        tier: "top",
        model: "claude-opus-5-5",
        calls: 1,
        inputTokens: 4_000,
        cachedInputTokens: 3_000,
        cacheWriteInputTokens: 0,
        outputTokens: 100,
        costUsd: 0.0066,
      },
    ]);
  });

  it("sends the observer one event for each call, whatever became of it", async () => {
    const used = usage({
      uncachedInputTokens: 1_000,
      cacheReadInputTokens: 3_000,
      outputTokens: 100,
    });
    const { client, events } = setup(
      [
        answer("ok", used),
        refusal("cyber", usage({ uncachedInputTokens: 10 })),
        failure("overloaded"),
      ],
      createBudget({ limitUsd: 0.05 }),
    );

    await client.call(request({ stage: "finder:logic" }));
    await client.call(request({ stage: "finder:security" }));
    await client.call(request({ stage: "finder:data" }));
    // Too dear for what is left: stopped before it was sent.
    await client.call(request({ stage: "verifier", tier: "top", maxOutputTokens: 100_000 }));

    expect(events.map((event) => [event.stage, event.outcome])).toEqual([
      ["finder:logic", "completed"],
      ["finder:security", "refused"],
      ["finder:data", "failed"],
      ["verifier", "over-budget"],
    ]);
    expect(events[0]).toEqual({
      stage: "finder:logic",
      tier: "mid",
      model: "claude-sonnet-5-5",
      outcome: "completed",
      detail: null,
      usage: used,
      costUsd: 0.0033,
      cacheReadShare: 0.75,
      durationMs: 25,
    });
    expect(events[1]).toMatchObject({ detail: "cyber" });
    expect(events[2]).toMatchObject({
      detail: "overloaded",
      usage: null,
      costUsd: 0,
      cacheReadShare: null,
    });
    expect(events[3]).toMatchObject({ model: "claude-opus-5-5", usage: null, costUsd: 0 });
  });

  it("is not affected by an observer that throws", async () => {
    const fake = createFakeProvider([answer("still fine")]);
    const client = createModelClient({
      providers: { anthropic: fake.provider },
      config: DEFAULT_CONFIG,
      budget: unlimitedBudget(),
      onCall: () => {
        throw new Error("the trace writer is broken");
      },
    });

    const result = await client.call(request());

    expect(result).toMatchObject({ kind: "completed", output: "still fine" });
  });
});

describe("an answer that must match a schema", () => {
  const Ruling = z.object({
    outcome: z.enum(["confirmed", "refuted"]),
    confidence: z.number().min(0).max(1),
    evidence: z.array(z.string()).default([]),
  });

  it("returns a value that parsed against the schema, typed from it", async () => {
    const { client, fake } = setup([answer('{"outcome":"confirmed","confidence":0.9}')]);

    const result = await client.call({ ...request(), output: Ruling });

    if (result.kind !== "completed") throw new Error(`unexpected: ${result.kind}`);
    // These property reads compile only because the result is typed from the schema.
    expect(result.output.outcome).toBe("confirmed");
    expect(result.output.confidence).toBe(0.9);
    // The schema's default was applied: the value is the parsed one, not the raw JSON.
    expect(result.output.evidence).toEqual([]);
    expect(fake.requests[0]?.output).toBe(Ruling);
  });

  it.each([
    ["is not JSON", "The finding is confirmed."],
    ["is JSON of the wrong shape", '{"outcome":"maybe","confidence":0.9}'],
    ["is out of range", '{"outcome":"confirmed","confidence":7}'],
    ["is empty", ""],
  ])(
    "fails with invalid-output when the answer %s, and still charges for it",
    async (_label, text) => {
      const { client, budget } = setup(
        [answer(text, usage({ uncachedInputTokens: 100, outputTokens: 20 }))],
        createBudget({ limitUsd: 1 }),
      );

      const result = await client.call({ ...request(), output: Ruling });

      expect(result).toMatchObject({
        kind: "failed",
        reason: "invalid-output",
        retryable: false,
        usage: { costUsd: 0.0004 },
      });
      expect(result).not.toHaveProperty("output");
      expect(nanoToUsd(budget.spent())).toBe(0.0004);
      expect(client.usage()).toHaveLength(1);
    },
  );

  it("says which field was wrong without repeating what the model wrote", async () => {
    const secretLooking = "do-not-echo-this-value";
    const { client } = setup([answer(`{"outcome":"${secretLooking}","confidence":0.9}`)]);

    const result = await client.call({ ...request(), output: Ruling });

    if (result.kind !== "failed") throw new Error(`unexpected: ${result.kind}`);
    expect(result.message).toContain("outcome");
    expect(result.message).not.toContain(secretLooking);
  });

  it("does not try to parse an answer that was cut off or that asked for tools", async () => {
    const { client } = setup([
      truncated('{"outcome":"confir'),
      toolCalls([{ id: "call_1", name: "read_file", input: { path: "a.ts" } }]),
    ]);

    const cut = await client.call({ ...request(), output: Ruling });
    const tools = await client.call({ ...request(), output: Ruling });

    expect(cut.kind).toBe("truncated");
    expect(tools.kind).toBe("tool-calls");
  });

  it("reports the outcome of a failed parse to the observer as a failure", async () => {
    const { client, events } = setup([answer("not json")]);

    await client.call({ ...request(), output: Ruling });

    expect(events[0]).toMatchObject({ outcome: "failed", detail: "invalid-output" });
  });
});
