import type Anthropic from "@anthropic-ai/sdk";
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import type { z } from "zod";
import type { ProviderRequest } from "../provider.ts";
import { jsonSchemaOf } from "../schema.ts";
import type { AssistantBlock, Message, ToolDefinition, UserBlock } from "../types.ts";

/** The name this adapter's own blocks carry in a conversation. */
export const PROVIDER = "anthropic";

/**
 * Our request as the SDK's parameters, or the reason it cannot be sent.
 *
 * What is deliberately absent: sampling parameters, a thinking setting, a
 * forced tool choice and an assistant prefill. Each is rejected by the models
 * this adapter is configured for. Thinking is left to the model's default,
 * which is on, and its depth is set by the effort.
 */
export type Translated =
  | { ok: true; params: Anthropic.MessageStreamParams }
  | { ok: false; problem: string };

const CACHED: Anthropic.CacheControlEphemeral = { type: "ephemeral" };

/**
 * A JSON schema the API accepts in strict mode. The SDK's own transform moves
 * the constraints a strict schema cannot hold (lengths, ranges) into the
 * description, so the model is still told about them.
 */
function strictSchemaOf(schema: z.ZodType): Record<string, unknown> {
  return transformJSONSchema(jsonSchemaOf(schema));
}

function toolOf(tool: ToolDefinition): Anthropic.Tool | string {
  const schema = strictSchemaOf(tool.input);
  if (schema.type !== "object") {
    return `the input of the tool "${tool.name}" must be an object`;
  }
  return {
    name: tool.name,
    description: tool.description,
    // Strict: the API guarantees the input matches the schema.
    strict: true,
    input_schema: { ...schema, type: "object" },
  };
}

function userBlock(block: UserBlock): Anthropic.ContentBlockParam {
  switch (block.kind) {
    case "text":
      return { type: "text", text: block.text };
    case "tool-result":
      return {
        type: "tool_result",
        tool_use_id: block.toolCallId,
        content: block.content,
        ...(block.isError ? { is_error: true } : {}),
      };
    default: {
      const unhandled: never = block;
      return unhandled;
    }
  }
}

function hasBlockTag(data: unknown): data is { type: string } {
  return (
    typeof data === "object" && data !== null && "type" in data && typeof data.type === "string"
  );
}

function assistantBlock(block: AssistantBlock): Anthropic.ContentBlockParam | string {
  switch (block.kind) {
    case "text":
      return { type: "text", text: block.text };
    case "tool-call":
      return { type: "tool_use", id: block.id, name: block.name, input: block.input };
    case "opaque":
      if (block.provider !== PROVIDER) {
        return `the conversation holds a block from another provider (${block.provider})`;
      }
      if (!hasBlockTag(block.data))
        return "the conversation holds an opaque block that is not a block";
      // The provider's own block, handed back untouched. Only the API can say
      // whether it is still valid, so nothing here inspects or rebuilds it.
      return block.data as Anthropic.ContentBlockParam;
    default: {
      const unhandled: never = block;
      return unhandled;
    }
  }
}

function messageOf(message: Message): Anthropic.MessageParam | string {
  if (message.role === "user") {
    return { role: "user", content: message.content.map(userBlock) };
  }
  const content: Anthropic.ContentBlockParam[] = [];
  for (const block of message.content) {
    const translated = assistantBlock(block);
    if (typeof translated === "string") return translated;
    content.push(translated);
  }
  return { role: "assistant", content };
}

export function toParams(request: ProviderRequest): Translated {
  // The model answers a user turn. A conversation that ends with the
  // assistant would be a prefill, which these models reject.
  if (request.messages.at(-1)?.role !== "user") {
    return { ok: false, problem: "the conversation must end with a user turn" };
  }

  const messages: Anthropic.MessageParam[] = [];
  for (const message of request.messages) {
    const translated = messageOf(message);
    if (typeof translated === "string") return { ok: false, problem: translated };
    messages.push(translated);
  }

  const tools: Anthropic.Tool[] = [];
  for (const tool of request.tools) {
    const translated = toolOf(tool);
    if (typeof translated === "string") return { ok: false, problem: translated };
    tools.push(translated);
  }

  const cached = request.cache !== "off";
  return {
    ok: true,
    params: {
      model: request.model,
      max_tokens: request.maxOutputTokens,
      output_config: {
        effort: request.effort,
        ...(request.output
          ? { format: { type: "json_schema", schema: strictSchemaOf(request.output) } }
          : {}),
      },
      // An empty text block is rejected, so no system prompt means no field.
      ...(request.system === ""
        ? {}
        : {
            system: [
              // The breakpoint at the end of the stable prefix. Tools are
              // rendered before the system prompt, so it covers them too.
              { type: "text", text: request.system, ...(cached ? { cache_control: CACHED } : {}) },
            ],
          }),
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      // For a loop of turns: the provider also caches the conversation so
      // far, moving its breakpoint forward as the conversation grows.
      ...(request.cache === "conversation" ? { cache_control: CACHED } : {}),
    },
  };
}
