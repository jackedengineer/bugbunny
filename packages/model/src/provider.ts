import type { z } from "zod";
import type {
  AssistantMessage,
  CacheMode,
  Effort,
  FailureReason,
  Message,
  TokenUsage,
  ToolDefinition,
} from "./types.ts";

/** A request with every choice already made. A provider translates it and nothing more. */
export interface ProviderRequest {
  model: string;
  effort: Effort;
  system: string;
  messages: readonly Message[];
  tools: readonly ToolDefinition[];
  /** When set, the provider is asked to constrain its answer to this shape. */
  output: z.ZodType | null;
  maxOutputTokens: number;
  cache: CacheMode;
  signal: AbortSignal | undefined;
}

/** Reasons a provider can report. `invalid-output` is decided later, by the client. */
export type ProviderFailureReason = Exclude<FailureReason, "invalid-output">;

export type ProviderResponse =
  | {
      kind: "message";
      stop: "end" | "tool-calls" | "max-tokens";
      message: AssistantMessage;
      usage: TokenUsage;
    }
  | { kind: "refused"; category: string | null; usage: TokenUsage }
  | {
      kind: "failed";
      reason: ProviderFailureReason;
      message: string;
      /** Set when the provider billed for tokens before failing. */
      usage: TokenUsage | null;
    };

/**
 * What an adapter for a model vendor implements. It holds no policy: pricing,
 * the budget and the shape of the result belong to the client, so every
 * provider gets them for nothing.
 */
export interface Provider {
  send(request: ProviderRequest): Promise<ProviderResponse>;
}
