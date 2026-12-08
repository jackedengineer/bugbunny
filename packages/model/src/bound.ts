import type { z } from "zod";
import { type ModelPrice, type NanoUsd, nanoUsd, type RateCard } from "./prices.ts";
import { jsonSchemaOf } from "./schema.ts";
import type { CacheMode, Message, ToolDefinition } from "./types.ts";

/**
 * The most a call could cost, worked out before it is sent. The budget
 * reserves this amount, which is what makes the spending limit a limit and
 * not a hope (ADR-0007).
 *
 * The idea: a token is at least one byte of text, so a request can never be
 * more tokens than it has bytes. That is loose, by three or four times for
 * code, and it cannot be low.
 */

/** The parts of a request that decide its cost. */
export interface BoundedRequest {
  system: string;
  messages: readonly Message[];
  tools: readonly ToolDefinition[];
  output: z.ZodType | null;
  maxOutputTokens: number;
  cache: CacheMode;
}

/**
 * Allowances, in tokens, for what a provider adds around the text we send:
 * role markers, block framing, the instructions it writes for tool use and
 * for structured output. They are generous on purpose. The live check
 * compares the whole bound with the provider's own count and fails if the
 * bound is ever the smaller.
 */
export const OVERHEAD = {
  request: 64,
  perMessage: 16,
  perBlock: 8,
  /** Added once when any tool is offered. */
  tools: 1_000,
  perTool: 64,
  /** Added once when the answer is constrained to a schema. */
  output: 500,
} as const;

// How a provider lays a schema out in its prompt is its own business: it may
// indent it or repeat parts of it. Counting it twice covers that.
const SCHEMA_ALLOWANCE = 2;

function bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function schemaBytes(schema: z.ZodType): number {
  return SCHEMA_ALLOWANCE * bytes(JSON.stringify(jsonSchemaOf(schema)));
}

function blockBytes(block: Message["content"][number]): number {
  switch (block.kind) {
    case "text":
      return bytes(block.text);
    case "tool-call":
      return bytes(block.id) + bytes(block.name) + bytes(JSON.stringify(block.input));
    case "tool-result":
      return bytes(block.toolCallId) + bytes(block.content);
    case "opaque":
      return bytes(JSON.stringify(block.data));
    default: {
      const unhandled: never = block;
      return unhandled;
    }
  }
}

/** An upper bound on the input tokens of a request: its bytes, plus the allowances. */
export function inputTokenBound(request: BoundedRequest): number {
  let tokens = OVERHEAD.request + bytes(request.system);

  for (const message of request.messages) {
    tokens += OVERHEAD.perMessage;
    for (const block of message.content) tokens += OVERHEAD.perBlock + blockBytes(block);
  }

  if (request.tools.length > 0) tokens += OVERHEAD.tools;
  for (const tool of request.tools) {
    tokens +=
      OVERHEAD.perTool + bytes(tool.name) + bytes(tool.description) + schemaBytes(tool.input);
  }

  if (request.output) tokens += OVERHEAD.output + schemaBytes(request.output);
  return tokens;
}

/** The dearer of two rate cards, field by field. */
function dearest(a: RateCard, b: RateCard): RateCard {
  return {
    inputPerToken: Math.max(a.inputPerToken, b.inputPerToken),
    cacheReadPerToken: Math.max(a.cacheReadPerToken, b.cacheReadPerToken),
    cacheWritePerToken: Math.max(a.cacheWritePerToken, b.cacheWritePerToken),
    outputPerToken: Math.max(a.outputPerToken, b.outputPerToken),
  };
}

/**
 * The most the request could cost: every possible input token at the dearest
 * rate that could apply to it, and the whole output allowance.
 */
export function worstCaseCost(request: BoundedRequest, price: ModelPrice): NanoUsd {
  const inputTokens = inputTokenBound(request);

  // If the prompt cannot pass the size at which a dearer card starts, the
  // standard card is certain. If it could, either card may apply.
  const card =
    price.largePrompt && inputTokens > price.largePrompt.overPromptTokens
      ? dearest(price.standard, price.largePrompt.card)
      : price.standard;

  // With caching on, any part of the input may be written to the cache, which
  // is the dearest way to send a token. With it off, none can be.
  const inputRate =
    request.cache === "off"
      ? card.inputPerToken
      : Math.max(card.inputPerToken, card.cacheReadPerToken, card.cacheWritePerToken);

  return nanoUsd(inputTokens * inputRate + request.maxOutputTokens * card.outputPerToken);
}
