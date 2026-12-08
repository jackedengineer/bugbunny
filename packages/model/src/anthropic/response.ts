import type Anthropic from "@anthropic-ai/sdk";
import type { ProviderResponse } from "../provider.ts";
import type { AssistantBlock, AssistantMessage, TokenUsage } from "../types.ts";
import { PROVIDER } from "./request.ts";

/** The four token counts, as the API reports them. Each is priced differently. */
export function usageOf(usage: Anthropic.Usage): TokenUsage {
  return {
    // `input_tokens` is only the part that was not cached.
    uncachedInputTokens: usage.input_tokens,
    cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteInputTokens: usage.cache_creation_input_tokens ?? 0,
    outputTokens: usage.output_tokens,
  };
}

function blockOf(block: Anthropic.ContentBlock): AssistantBlock {
  if (block.type === "text") return { kind: "text", text: block.text };
  if (block.type === "tool_use") {
    return { kind: "tool-call", id: block.id, name: block.name, input: block.input };
  }
  // Thinking, and anything else only the API understands. Kept as the object
  // that arrived, because it has to go back exactly as it came.
  return { kind: "opaque", provider: PROVIDER, data: block };
}

function assistantMessage(message: Anthropic.Message): AssistantMessage {
  return { role: "assistant", content: message.content.map(blockOf) };
}

/** The SDK's finished message as a provider response. Decides nothing beyond what the stop reason says. */
export function fromMessage(message: Anthropic.Message): ProviderResponse {
  const usage = usageOf(message.usage);

  switch (message.stop_reason) {
    case "end_turn":
      return { kind: "message", stop: "end", message: assistantMessage(message), usage };
    case "tool_use":
      return { kind: "message", stop: "tool-calls", message: assistantMessage(message), usage };
    case "max_tokens":
      return { kind: "message", stop: "max-tokens", message: assistantMessage(message), usage };
    case "refusal":
      // Branch on the stop reason alone: the details may be missing. Whatever
      // content came with a refusal is partial and is not passed on.
      return { kind: "refused", category: message.stop_details?.category ?? null, usage };
    case "model_context_window_exceeded":
      return {
        kind: "failed",
        reason: "context-too-large",
        message: "the conversation no longer fits in the model's context window",
        usage,
      };
    case "stop_sequence":
    case "pause_turn":
    case null:
      // Stop sequences and server tools are never requested, so these mean
      // something is not as this adapter assumes.
      return {
        kind: "failed",
        reason: "unexpected-stop",
        message: `the model stopped for a reason this adapter does not ask for: ${message.stop_reason}`,
        usage,
      };
    default: {
      const unhandled: never = message.stop_reason;
      return unhandled;
    }
  }
}
