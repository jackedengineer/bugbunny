import Anthropic from "@anthropic-ai/sdk";
import type { Provider } from "../provider.ts";
import { failureOf } from "./errors.ts";
import { toParams } from "./request.ts";
import { fromMessage, usageOf } from "./response.ts";

export interface AnthropicProviderOptions {
  /**
   * The key to call with. Left out, the SDK finds credentials itself: the
   * `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` variable, or a signed-in profile.
   */
  apiKey?: string;
  /** For a proxy. Left out, the SDK uses `ANTHROPIC_BASE_URL` or the public API. */
  baseURL?: string;
  /** Replaces the transport. Tests use it to serve recorded responses. */
  fetch?: typeof fetch;
  /** How often the SDK retries a request that failed before a response began. Its default is 2. */
  maxRetries?: number;
  timeoutMs?: number;
}

/**
 * The adapter over Anthropic's official SDK. It translates a request, makes
 * one streamed call and translates what comes back. It holds no policy.
 *
 * Every call streams and waits for the finished message: one code path, and
 * no HTTP timeout on a long answer. There is no retry loop here. The SDK
 * retries a request that failed before a response began; a failure after that
 * is returned for the caller to decide.
 */
export function createAnthropicProvider(options: AnthropicProviderOptions = {}): Provider {
  const client = new Anthropic({
    ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
    ...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }),
    ...(options.timeoutMs === undefined ? {} : { timeout: options.timeoutMs }),
  });
  // Scrubbed from any error message before it leaves this adapter.
  const secrets = options.apiKey === undefined ? [] : [options.apiKey];

  return {
    async send(request) {
      const translated = toParams(request);
      if (!translated.ok) {
        return {
          kind: "failed",
          reason: "invalid-request",
          message: translated.problem,
          usage: null,
        };
      }

      const stream = client.messages.stream(
        translated.params,
        request.signal ? { signal: request.signal } : {},
      );
      let message: Anthropic.Message;
      try {
        message = await stream.finalMessage();
      } catch (error) {
        // If the answer had begun, the API read the prompt and bills for the
        // call. The input is known from the start of the stream. What it
        // generated before breaking is not, so the whole output allowance is
        // reported: the budget must never record less than was really spent.
        const begun = stream.currentMessage;
        return {
          kind: "failed",
          ...failureOf(error, secrets),
          usage: begun ? { ...usageOf(begun.usage), outputTokens: request.maxOutputTokens } : null,
        };
      }
      return fromMessage(message);
    },
  };
}
