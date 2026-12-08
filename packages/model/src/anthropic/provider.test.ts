import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createBudget } from "../budget.ts";
import { type CallEvent, createModelClient } from "../client.ts";
import { DEFAULT_CONFIG } from "../config.ts";
import type { ProviderRequest } from "../provider.ts";
import { createReplayFetch, loadRecording } from "../testing/replay-fetch.ts";
import { createAnthropicProvider } from "./provider.ts";

/** A key-shaped string, put together here so that none is written out whole in this file. */
const KEY = ["sk", "ant", "api03", "Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp"].join("-");

function request(overrides: Partial<ProviderRequest> = {}): ProviderRequest {
  return {
    model: "claude-sonnet-5-5",
    effort: "medium",
    system: "You review code.",
    messages: [{ role: "user", content: [{ kind: "text", text: "Review src/billing/charge.ts" }] }],
    tools: [],
    output: null,
    maxOutputTokens: 2_000,
    cache: "prefix",
    signal: undefined,
    ...overrides,
  };
}

/** The real SDK, with only its `fetch` replaced by one that serves these recordings in order. */
async function setup(names: readonly string[], options: { maxRetries?: number } = {}) {
  const replay = createReplayFetch(await Promise.all(names.map(loadRecording)));
  const provider = createAnthropicProvider({
    apiKey: KEY,
    fetch: replay.fetch,
    maxRetries: options.maxRetries ?? 0,
  });
  return { provider, replay };
}

const readFile = {
  name: "read_file",
  description: "Read one file from the repository.",
  input: z.object({ path: z.string().min(1) }),
};

describe("what the SDK sends", () => {
  it("is one streamed POST to the Messages API, in the documented shape", async () => {
    const { provider, replay } = await setup(["text-answer"]);

    await provider.send(request({ tools: [readFile], cache: "conversation" }));

    replay.assertExhausted();
    const [sent] = replay.requests;
    expect(sent?.method).toBe("POST");
    expect(sent?.url).toBe("https://api.anthropic.com/v1/messages");
    // The key travels in one header and nowhere else. (SDK 1.18 sends it as a
    // bearer token; the header name is the SDK's business, not this adapter's.)
    expect(sent?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(sent?.body)).not.toContain(KEY);
    expect(sent?.headers["anthropic-version"]).toBe("2026-10-21");
    expect(sent?.body).toEqual({
      model: "claude-sonnet-5-5",
      max_tokens: 2_000,
      stream: true,
      output_config: { effort: "medium" },
      cache_control: { type: "ephemeral" },
      system: [{ type: "text", text: "You review code.", cache_control: { type: "ephemeral" } }],
      messages: [
        { role: "user", content: [{ type: "text", text: "Review src/billing/charge.ts" }] },
      ],
      tools: [
        {
          name: "read_file",
          description: "Read one file from the repository.",
          strict: true,
          input_schema: {
            type: "object",
            properties: { path: { type: "string", description: "{minLength: 1}" } },
            required: ["path"],
            additionalProperties: false,
          },
        },
      ],
    });
  });

  it("carries nothing the models reject, with or without a schema", async () => {
    const { provider, replay } = await setup(["structured-answer"]);

    await provider.send(
      request({ model: "claude-opus-5-5", effort: "high", output: z.object({ ok: z.boolean() }) }),
    );

    const body = z.record(z.string(), z.unknown()).parse(replay.requests[0]?.body);
    for (const forbidden of ["temperature", "top_p", "top_k", "thinking", "tool_choice"]) {
      expect(body).not.toHaveProperty(forbidden);
    }
    expect(body.output_config).toEqual({
      effort: "high",
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
          additionalProperties: false,
        },
      },
    });
  });

  it("sends nothing at all for a request it cannot translate", async () => {
    const { provider, replay } = await setup([]);

    const response = await provider.send(request({ messages: [] }));

    expect(response).toEqual({
      kind: "failed",
      reason: "invalid-request",
      message: "the conversation must end with a user turn",
      usage: null,
    });
    expect(replay.requests).toHaveLength(0);
  });
});

describe("what comes back", () => {
  it("is the text of a streamed answer, its thinking kept opaque, and what it used", async () => {
    const { provider } = await setup(["text-answer"]);

    const response = await provider.send(request());

    expect(response).toMatchObject({
      kind: "message",
      stop: "end",
      message: {
        role: "assistant",
        content: [
          { kind: "opaque", provider: "anthropic", data: { type: "thinking" } },
          {
            kind: "text",
            text: "The loop stops one short: `i < length - 1` skips the last invoice.",
          },
        ],
      },
      usage: {
        uncachedInputTokens: 412,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 58,
      },
    });
  });

  it("is a tool call whose input was assembled from the stream", async () => {
    const { provider } = await setup(["tool-call"]);

    const response = await provider.send(request({ tools: [readFile] }));

    expect(response).toMatchObject({
      kind: "message",
      stop: "tool-calls",
      message: {
        content: [
          { kind: "opaque" },
          { kind: "text", text: "I will read the file first." },
          {
            kind: "tool-call",
            id: "toolu_01HandWritten",
            name: "read_file",
            input: { path: "src/billing/charge.ts" },
          },
        ],
      },
      usage: { uncachedInputTokens: 455, outputTokens: 71 },
    });
  });

  it("sends the assistant's turn back as it came on the next call", async () => {
    const { provider, replay } = await setup(["tool-call", "text-answer"]);
    const first = await provider.send(request({ tools: [readFile], cache: "conversation" }));
    if (first.kind !== "message") throw new Error("unexpected");

    // What a loop does: append the assistant's message, then the tool's result.
    await provider.send(
      request({
        tools: [readFile],
        cache: "conversation",
        messages: [
          ...request().messages,
          first.message,
          {
            role: "user",
            content: [
              {
                kind: "tool-result",
                toolCallId: "toolu_01HandWritten",
                content: "for (let i = 0; i < length - 1; i++) charge(invoices[i]);",
                isError: false,
              },
            ],
          },
        ],
      }),
    );

    replay.assertExhausted();
    const body = z.object({ messages: z.array(z.unknown()) }).parse(replay.requests[1]?.body);
    expect(body.messages[1]).toEqual({
      role: "assistant",
      content: [
        {
          type: "thinking",
          thinking: "",
          signature: "EqQBCkYIBxgCKkBhand-written-signature-not-a-real-one",
        },
        { type: "text", text: "I will read the file first." },
        {
          type: "tool_use",
          id: "toolu_01HandWritten",
          name: "read_file",
          input: { path: "src/billing/charge.ts" },
        },
      ],
    });
  });

  it("reports what was read from and written to the cache", async () => {
    const { provider } = await setup(["cached-call"]);

    const response = await provider.send(request());

    expect(response.usage).toEqual({
      uncachedInputTokens: 40,
      cacheReadInputTokens: 3_800,
      cacheWriteInputTokens: 120,
      outputTokens: 12,
    });
  });

  it("is a truncated message when the answer hit the output limit", async () => {
    const { provider } = await setup(["truncated-answer"]);

    expect(await provider.send(request())).toMatchObject({ kind: "message", stop: "max-tokens" });
  });

  it("is a refusal, with its category and what it cost, when the request was declined", async () => {
    const { provider } = await setup(["refusal"]);

    expect(await provider.send(request({ model: "claude-opus-5-5" }))).toEqual({
      kind: "refused",
      category: "cyber",
      usage: {
        uncachedInputTokens: 880,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 1,
      },
    });
  });
});

describe("what can go wrong", () => {
  it.each([
    ["error-401", "authentication"],
    ["error-400", "invalid-request"],
    ["error-402", "billing"],
    ["error-429", "rate-limited"],
    ["error-429-spend-limit", "billing"],
    ["error-500", "server"],
    ["error-529", "overloaded"],
  ])("%s is reported as %s, not thrown", async (recording, reason) => {
    const { provider, replay } = await setup([recording]);

    const response = await provider.send(request());

    replay.assertExhausted();
    // The API refused before doing any work, so nothing was billed.
    expect(response).toMatchObject({ kind: "failed", reason, usage: null });
  });

  it.each([
    ["stream-overloaded", "overloaded"],
    ["stream-dropped", "connection"],
  ])(
    "%s, after the answer had begun, is charged for the most it could have used",
    async (recording, reason) => {
      const { provider } = await setup([recording]);

      const response = await provider.send(request({ maxOutputTokens: 2_000 }));

      // The API had read the prompt and started to answer, so it bills for
      // this call. The input is known from the start of the stream. What was
      // generated before it broke is not, so the whole output allowance is
      // charged: the budget must never record less than was really spent.
      expect(response).toEqual({
        kind: "failed",
        reason,
        message: expect.any(String),
        usage: {
          uncachedInputTokens: 300,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 2_000,
        },
      });
    },
  );

  it("lets the SDK retry what can be retried before a response starts", async () => {
    const { provider, replay } = await setup(["error-529", "text-answer"], { maxRetries: 1 });

    const response = await provider.send(request());

    replay.assertExhausted();
    expect(replay.requests).toHaveLength(2);
    expect(response.kind).toBe("message");
  });

  it("stops when the caller cancels, and says so", async () => {
    const { provider } = await setup(["never-answers"]);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);

    const response = await provider.send(request({ signal: controller.signal }));

    expect(response).toMatchObject({ kind: "failed", reason: "aborted" });
  });

  it("never reaches the network: a request with no recording fails", async () => {
    const { provider, replay } = await setup([]);

    const response = await provider.send(request());

    expect(replay.unrecorded()).toBe(1);
    expect(() => replay.assertExhausted()).toThrow(/no recording/);
    expect(response).toMatchObject({ kind: "failed", reason: "connection" });
  });
});

describe("the provider behind the client", () => {
  it("prices a real response, and keeps the key out of everything it returns", async () => {
    const replay = createReplayFetch([
      await loadRecording("cached-call"),
      await loadRecording("error-401"),
    ]);
    const events: CallEvent[] = [];
    const client = createModelClient({
      providers: {
        anthropic: createAnthropicProvider({ apiKey: KEY, fetch: replay.fetch, maxRetries: 0 }),
      },
      config: DEFAULT_CONFIG,
      budget: createBudget({ limitUsd: 1 }),
      onCall: (event) => events.push(event),
    });
    const ask = {
      stage: "verifier",
      tier: "mid" as const,
      system: "You review code.",
      messages: [
        { role: "user" as const, content: [{ kind: "text" as const, text: "Is it right?" }] },
      ],
      maxOutputTokens: 500,
    };

    const answered = await client.call(ask);
    const refusedByApi = await client.call(ask);

    // Claude Sonnet 5.5: 40 x $2/M + 3,800 x $0.10/M + 120 x $2.50/M + 12 x $10/M
    //                  = $0.00008 + $0.00038 + $0.0003 + $0.00012 = $0.00088
    expect(answered).toMatchObject({
      kind: "completed",
      output: "Confirmed.",
      usage: { model: "claude-sonnet-5-5", costUsd: 0.00088 },
    });
    expect(refusedByApi).toMatchObject({ kind: "failed", reason: "authentication" });
    expect(events[0]?.cacheReadShare).toBeCloseTo(3_800 / 3_960, 10);

    const everything = JSON.stringify([answered, refusedByApi, client.usage(), events]);
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain("sk-ant");
  });
});
