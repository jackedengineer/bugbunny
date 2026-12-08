import type {
  Provider,
  ProviderFailureReason,
  ProviderRequest,
  ProviderResponse,
} from "../provider.ts";
import type { TokenUsage, ToolCall } from "../types.ts";

/**
 * A provider that answers from a script, so that everything built on the
 * model layer can be tested without a model, a key or a network.
 */

/** A scripted reply, or a function that works one out from the request it was sent. */
export type Scripted =
  | ProviderResponse
  | ((request: ProviderRequest) => ProviderResponse | Promise<ProviderResponse>);

export interface FakeProvider {
  provider: Provider;
  /** Every request received, in order. */
  requests: ProviderRequest[];
}

const SMALL_USAGE: TokenUsage = {
  uncachedInputTokens: 100,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 20,
};

function usageOf(usage: Partial<TokenUsage>): TokenUsage {
  return { ...SMALL_USAGE, ...usage };
}

/** Replies in order, one per call. Running out of script is a mistake in the test. */
export function createFakeProvider(script: readonly Scripted[]): FakeProvider {
  const requests: ProviderRequest[] = [];
  return {
    requests,
    provider: {
      async send(request) {
        const next = script[requests.length];
        requests.push(request);
        if (next === undefined) {
          throw new Error(
            `the fake provider was called ${requests.length} times but scripted for ${script.length}`,
          );
        }
        return typeof next === "function" ? next(request) : next;
      },
    },
  };
}

/** The model finished with this text. */
export function answer(text: string, usage: Partial<TokenUsage> = {}): ProviderResponse {
  return {
    kind: "message",
    stop: "end",
    message: { role: "assistant", content: [{ kind: "text", text }] },
    usage: usageOf(usage),
  };
}

/** The model stopped to have these tools run. */
export function toolCalls(
  calls: readonly ToolCall[],
  usage: Partial<TokenUsage> = {},
): ProviderResponse {
  return {
    kind: "message",
    stop: "tool-calls",
    message: {
      role: "assistant",
      content: calls.map((call) => ({ kind: "tool-call" as const, ...call })),
    },
    usage: usageOf(usage),
  };
}

/** The answer was cut off at the output limit. */
export function truncated(text: string, usage: Partial<TokenUsage> = {}): ProviderResponse {
  return {
    kind: "message",
    stop: "max-tokens",
    message: { role: "assistant", content: [{ kind: "text", text }] },
    usage: usageOf(usage),
  };
}

/** The provider declined the request. */
export function refusal(
  category: string | null,
  usage: Partial<TokenUsage> = {},
): ProviderResponse {
  return { kind: "refused", category, usage: usageOf(usage) };
}

/** The call failed. Pass usage when the provider billed for tokens first. */
export function failure(
  reason: ProviderFailureReason,
  message = `scripted failure: ${reason}`,
  usage: TokenUsage | null = null,
): ProviderResponse {
  return { kind: "failed", reason, message, usage };
}
