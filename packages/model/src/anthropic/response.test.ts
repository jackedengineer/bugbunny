import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { toParams } from "./request.ts";
import { fromMessage } from "./response.ts";

function usage(overrides: Partial<Anthropic.Usage> = {}): Anthropic.Usage {
  return {
    cache_creation: null,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    inference_geo: null,
    input_tokens: 120,
    output_tokens: 40,
    output_tokens_details: null,
    server_tool_use: null,
    service_tier: "standard",
    speed: null,
    ...overrides,
  };
}

function message(overrides: Partial<Anthropic.Message> = {}): Anthropic.Message {
  return {
    id: "msg_01",
    container: null,
    content: [{ type: "text", text: "The loop stops one short.", citations: null }],
    diagnostics: null,
    model: "claude-sonnet-5-5",
    role: "assistant",
    stop_details: null,
    stop_reason: "end_turn",
    stop_sequence: null,
    type: "message",
    usage: usage(),
    ...overrides,
  };
}

const thinking: Anthropic.ThinkingBlock = {
  type: "thinking",
  thinking: "",
  signature: "EqQBCkYIBxgCKkB-opaque-signature",
};

const toolUse: Anthropic.ToolUseBlock = {
  type: "tool_use",
  id: "toolu_01",
  name: "read_file",
  input: { path: "src/a.ts" },
  caller: { type: "direct" },
};

describe("usage", () => {
  it("is read as uncached, cache-read, cache-write and output tokens", () => {
    const response = fromMessage(
      message({
        usage: usage({
          input_tokens: 1_200,
          cache_read_input_tokens: 9_000,
          cache_creation_input_tokens: 300,
          output_tokens: 450,
        }),
      }),
    );

    expect(response.usage).toEqual({
      uncachedInputTokens: 1_200,
      cacheReadInputTokens: 9_000,
      cacheWriteInputTokens: 300,
      outputTokens: 450,
    });
  });

  it("reads a cache figure the API left out as zero", () => {
    const response = fromMessage(
      message({
        usage: usage({ cache_read_input_tokens: null, cache_creation_input_tokens: null }),
      }),
    );

    expect(response.usage).toMatchObject({ cacheReadInputTokens: 0, cacheWriteInputTokens: 0 });
  });
});

describe("why the model stopped", () => {
  it("returns a finished answer as a message that ended", () => {
    expect(fromMessage(message())).toEqual({
      kind: "message",
      stop: "end",
      message: {
        role: "assistant",
        content: [{ kind: "text", text: "The loop stops one short." }],
      },
      usage: {
        uncachedInputTokens: 120,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 40,
      },
    });
  });

  it("returns a request for tools with each call's id, name and input", () => {
    const response = fromMessage(
      message({
        stop_reason: "tool_use",
        content: [{ type: "text", text: "I will read it.", citations: null }, toolUse],
      }),
    );

    expect(response).toMatchObject({
      kind: "message",
      stop: "tool-calls",
      message: {
        content: [
          { kind: "text", text: "I will read it." },
          { kind: "tool-call", id: "toolu_01", name: "read_file", input: { path: "src/a.ts" } },
        ],
      },
    });
  });

  it("returns an answer cut off at the output limit as such", () => {
    expect(fromMessage(message({ stop_reason: "max_tokens" }))).toMatchObject({
      kind: "message",
      stop: "max-tokens",
    });
  });

  it.each([["cyber" as const], ["general_harms" as const]])(
    "returns a refusal in the %s category as a refusal, without its content",
    (category) => {
      const response = fromMessage(
        message({
          stop_reason: "refusal",
          stop_details: { type: "refusal", category, explanation: "declined" },
          content: [
            { type: "text", text: "Here is a partial answer that must not", citations: null },
          ],
          usage: usage({ input_tokens: 800, output_tokens: 6 }),
        }),
      );

      expect(response).toEqual({
        kind: "refused",
        category,
        usage: {
          uncachedInputTokens: 800,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 6,
        },
      });
      expect(JSON.stringify(response)).not.toContain("partial answer");
    },
  );

  it("returns a refusal whose details are missing with no category", () => {
    // The reference says to branch on the stop reason: the details can be null.
    expect(fromMessage(message({ stop_reason: "refusal", stop_details: null }))).toMatchObject({
      kind: "refused",
      category: null,
    });
    expect(
      fromMessage(
        message({
          stop_reason: "refusal",
          stop_details: { type: "refusal", category: null, explanation: null },
        }),
      ),
    ).toMatchObject({ kind: "refused", category: null });
  });

  it("fails, charged, when the conversation no longer fits the model", () => {
    expect(fromMessage(message({ stop_reason: "model_context_window_exceeded" }))).toMatchObject({
      kind: "failed",
      reason: "context-too-large",
      usage: { uncachedInputTokens: 120 },
    });
  });

  it.each([["stop_sequence" as const], ["pause_turn" as const], [null]])(
    "fails with unexpected-stop for a stop reason this adapter never asks for: %s",
    (stop_reason) => {
      const response = fromMessage(message({ stop_reason }));

      expect(response).toMatchObject({ kind: "failed", reason: "unexpected-stop" });
      expect(response.usage).not.toBeNull();
    },
  );
});

describe("blocks only the provider understands", () => {
  it("come back opaque, as the very object the API returned", () => {
    const response = fromMessage(
      message({ stop_reason: "tool_use", content: [thinking, toolUse] }),
    );

    if (response.kind !== "message") throw new Error("unexpected");
    const [first] = response.message.content;
    expect(first).toEqual({ kind: "opaque", provider: "anthropic", data: thinking });
    if (first?.kind !== "opaque") throw new Error("unexpected");
    expect(first.data).toBe(thinking);
  });

  it("reach the API again exactly as they arrived, after a round trip through the conversation", () => {
    const redacted: Anthropic.RedactedThinkingBlock = { type: "redacted_thinking", data: "ZW5j" };
    const response = fromMessage(
      message({ stop_reason: "tool_use", content: [thinking, redacted, toolUse] }),
    );
    if (response.kind !== "message") throw new Error("unexpected");

    // What a loop does: append the assistant's message, then the tool result.
    const next = toParams({
      model: "claude-sonnet-5-5",
      effort: "medium",
      system: "You review code.",
      messages: [
        { role: "user", content: [{ kind: "text", text: "Review src/a.ts" }] },
        response.message,
        {
          role: "user",
          content: [{ kind: "tool-result", toolCallId: "toolu_01", content: "x", isError: false }],
        },
      ],
      tools: [],
      output: null,
      maxOutputTokens: 1_000,
      cache: "conversation",
      signal: undefined,
    });

    if (!next.ok) throw new Error(next.problem);
    const assistant = next.params.messages[1];
    const content = Array.isArray(assistant?.content) ? assistant.content : [];
    expect(content[0]).toBe(thinking);
    expect(content[1]).toBe(redacted);
    expect(JSON.stringify(content[0])).toBe(JSON.stringify(thinking));
    expect(content[2]).toEqual({
      type: "tool_use",
      id: "toolu_01",
      name: "read_file",
      input: { path: "src/a.ts" },
    });
  });
});
