import type { z } from "zod";

/**
 * A role a model plays, not a model. Configuration decides which model and
 * how much effort each tier gets, so swapping models never touches a caller.
 */
export const TIERS = ["small", "mid", "top"] as const;
export type Tier = (typeof TIERS)[number];

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export interface TextBlock {
  kind: "text";
  text: string;
}

/** The model asking for a tool to be run. `input` is whatever the model wrote. */
export interface ToolCallBlock {
  kind: "tool-call";
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResultBlock {
  kind: "tool-result";
  toolCallId: string;
  content: string;
  isError: boolean;
}

/**
 * Something only its provider understands, such as a thinking block. It is
 * never read here. It must go back to the provider exactly as it came,
 * because current models reject a conversation whose history was altered.
 */
export interface OpaqueBlock {
  kind: "opaque";
  provider: string;
  data: unknown;
}

// Each role can hold only what it can legally say, so a tool result in an
// assistant turn, or a tool call in a user turn, does not compile.
export type UserBlock = TextBlock | ToolResultBlock;
export type AssistantBlock = TextBlock | ToolCallBlock | OpaqueBlock;

export interface UserMessage {
  role: "user";
  content: UserBlock[];
}

export interface AssistantMessage {
  role: "assistant";
  content: AssistantBlock[];
}

export type Message = UserMessage | AssistantMessage;

export interface ToolDefinition {
  name: string;
  description: string;
  /** What the tool takes. Sent to the provider as a strict JSON schema. */
  input: z.ZodType;
}

/**
 * How much of a request the provider should cache.
 * - `prefix`: the system prompt and tools. For one-off calls that share instructions.
 * - `conversation`: the prefix and the growing conversation. For a loop of turns.
 * - `off`: nothing.
 */
export type CacheMode = "prefix" | "conversation" | "off";

export interface ModelRequest {
  /** Who is asking. Usage is reported under this name. */
  stage: string;
  tier: Tier;
  /** Stable instructions. This is the part that is cached. */
  system: string;
  /** Append-only: add turns to the end, never edit an earlier one. */
  messages: readonly Message[];
  tools?: readonly ToolDefinition[];
  /** A hard ceiling on the answer, enforced by the provider. It also bounds the cost. */
  maxOutputTokens: number;
  /** Defaults to `prefix`. */
  cache?: CacheMode;
  signal?: AbortSignal;
}

/** What a call used, as the provider reported it. The four kinds are priced differently. */
export interface TokenUsage {
  /** Input sent at the full price. */
  uncachedInputTokens: number;
  /** Input the provider already had. Cheap. */
  cacheReadInputTokens: number;
  /** Input the provider stored for next time. Dearer than not caching. */
  cacheWriteInputTokens: number;
  outputTokens: number;
}

export interface CallUsage extends TokenUsage {
  model: string;
  costUsd: number;
  durationMs: number;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export const FAILURE_REASONS = [
  "invalid-output",
  "context-too-large",
  "unexpected-stop",
  "authentication",
  // The account cannot pay: no credit, or its spend cap is reached. Waiting does not help.
  "billing",
  "rate-limited",
  "overloaded",
  "invalid-request",
  "server",
  "connection",
  "timeout",
  "aborted",
  // The adapter itself broke. Not something the provider reported.
  "internal",
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

/**
 * Whether trying the same call again could succeed. One table, so the answer
 * for a reason is the same whichever provider reported it.
 */
export const RETRYABLE: Record<FailureReason, boolean> = {
  "invalid-output": false,
  "context-too-large": false,
  "unexpected-stop": false,
  authentication: false,
  billing: false,
  "rate-limited": true,
  overloaded: true,
  "invalid-request": false,
  server: true,
  connection: true,
  timeout: true,
  aborted: false,
  internal: false,
};

/** Every way a call can end. A caller switches on `kind` and must handle each. */
export type ModelResult<T> =
  | { kind: "completed"; output: T; message: AssistantMessage; usage: CallUsage }
  | { kind: "tool-calls"; calls: ToolCall[]; message: AssistantMessage; usage: CallUsage }
  | { kind: "truncated"; message: AssistantMessage; usage: CallUsage }
  | { kind: "refused"; category: string | null; usage: CallUsage }
  | { kind: "over-budget"; neededUsd: number; remainingUsd: number }
  | {
      kind: "failed";
      reason: FailureReason;
      retryable: boolean;
      message: string;
      usage: CallUsage | null;
    };
