import { describe, expect, it } from "vitest";
import {
  type AssistantMessage,
  FAILURE_REASONS,
  type ModelResult,
  RETRYABLE,
  type UserMessage,
} from "./types.ts";

/**
 * Most of this file is checked by the compiler, not at run time: each
 * `@ts-expect-error` line is a conversation that must not compile. If one of
 * them starts compiling, `pnpm typecheck` fails here.
 */

describe("what a conversation can hold", () => {
  it("lets a user turn carry text and tool results", () => {
    const turn: UserMessage = {
      role: "user",
      content: [
        { kind: "text", text: "Review this." },
        {
          kind: "tool-result",
          toolCallId: "call_1",
          content: "export const a = 1;",
          isError: false,
        },
      ],
    };

    expect(turn.content).toHaveLength(2);
  });

  it("lets an assistant turn carry text, tool calls and blocks only its provider understands", () => {
    const turn: AssistantMessage = {
      role: "assistant",
      content: [
        { kind: "opaque", provider: "anthropic", data: { type: "thinking", signature: "sig" } },
        { kind: "text", text: "I will read the file." },
        { kind: "tool-call", id: "call_1", name: "read_file", input: { path: "src/a.ts" } },
      ],
    };

    expect(turn.content).toHaveLength(3);
  });

  it("does not compile a turn that says what its role cannot", () => {
    const userCallingATool: UserMessage = {
      role: "user",
      // @ts-expect-error a user turn cannot ask for a tool to be run
      content: [{ kind: "tool-call", id: "call_1", name: "read_file", input: {} }],
    };
    const userWithOpaque: UserMessage = {
      role: "user",
      // @ts-expect-error a user turn cannot carry a provider's private block
      content: [{ kind: "opaque", provider: "anthropic", data: {} }],
    };
    const assistantWithResult: AssistantMessage = {
      role: "assistant",
      // @ts-expect-error an assistant turn cannot carry a tool's result
      content: [{ kind: "tool-result", toolCallId: "call_1", content: "x", isError: false }],
    };

    expect([userCallingATool, userWithOpaque, assistantWithResult]).toHaveLength(3);
  });
});

describe("the outcomes of a call", () => {
  /** Compiles only while every outcome is handled: a seventh would make `unhandled` an error. */
  function describeOutcome(result: ModelResult<string>): string {
    switch (result.kind) {
      case "completed":
        return result.output;
      case "tool-calls":
        return `${result.calls.length} tool calls`;
      case "truncated":
        return "cut off";
      case "refused":
        return `refused: ${result.category ?? "no category"}`;
      case "over-budget":
        return `needs $${result.neededUsd}`;
      case "failed":
        return result.reason;
      default: {
        const unhandled: never = result;
        return unhandled;
      }
    }
  }

  it("are six, and a refusal is one of its own", () => {
    const refused: ModelResult<string> = {
      kind: "refused",
      category: "cyber",
      usage: {
        model: "claude-opus-5-5",
        uncachedInputTokens: 10,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 0,
        costUsd: 0.00004,
        durationMs: 12,
      },
    };

    expect(describeOutcome(refused)).toBe("refused: cyber");
    // @ts-expect-error a refusal has no output to read by mistake
    expect(refused.output).toBeUndefined();
  });

  it("says for every failure reason whether trying again could help", () => {
    expect(Object.keys(RETRYABLE).sort()).toEqual([...FAILURE_REASONS].sort());
    expect(FAILURE_REASONS.filter((reason) => RETRYABLE[reason])).toEqual([
      "rate-limited",
      "overloaded",
      "server",
      "connection",
      "timeout",
    ]);
  });
});
