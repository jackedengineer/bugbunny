import Anthropic from "@anthropic-ai/sdk";
import type { ProviderFailureReason } from "../provider.ts";

/**
 * Turns whatever the SDK threw into a reason a caller can act on.
 *
 * Classification is by the SDK's error class, and for errors raised in the
 * middle of a stream, which carry no HTTP status, by the API's error type.
 * Never by the wording of a message, which can change.
 */

const MAX_MESSAGE_CHARS = 500;

// Anything shaped like one of the provider's keys, whoever supplied it.
const KEY_SHAPED = /sk-ant-[A-Za-z0-9_-]{8,}/g;

/** The monthly spend cap arrives as a 429 but is not a rate limit: waiting does not lift it. */
const SPEND_LIMIT_CODE = "enforced_spend_limit_reached";

function byType(type: Anthropic.ErrorType | null): ProviderFailureReason {
  switch (type) {
    case "overloaded_error":
      return "overloaded";
    case "rate_limit_error":
      return "rate-limited";
    case "timeout_error":
      return "timeout";
    case "authentication_error":
    case "permission_error":
      return "authentication";
    case "billing_error":
      return "billing";
    case "invalid_request_error":
    case "not_found_error":
    case "conflict_error":
    case "memory_precondition_failed_error":
    case "memory_path_conflict_error":
      return "invalid-request";
    case "api_error":
    case null:
      // The provider failed, or did not say how. Worth one more try.
      return "server";
    default: {
      const unhandled: never = type;
      return unhandled;
    }
  }
}

function reasonOf(error: unknown): ProviderFailureReason {
  // Most specific first: several of these classes extend one another.
  if (error instanceof Anthropic.APIUserAbortError) return "aborted";
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "timeout";
  if (error instanceof Anthropic.APIConnectionError) return "connection";
  if (error instanceof Anthropic.RateLimitError) {
    return error.errorCode === SPEND_LIMIT_CODE ? "billing" : "rate-limited";
  }
  if (error instanceof Anthropic.AuthenticationError) return "authentication";
  if (error instanceof Anthropic.PermissionDeniedError) return "authentication";
  if (error instanceof Anthropic.PaymentRequiredError) return "billing";
  if (error instanceof Anthropic.OverloadedError) return "overloaded";
  if (error instanceof Anthropic.RequestTimeoutError) return "timeout";
  if (error instanceof Anthropic.GatewayTimeoutError) return "timeout";
  if (error instanceof Anthropic.InternalServerError) return "server";
  if (error instanceof Anthropic.APIError) {
    // Any other 4xx is something wrong with the request itself.
    if (error.status !== undefined) return error.status >= 500 ? "server" : "invalid-request";
    // No status: the error arrived inside a stream. Its type is all there is.
    return byType(error.type);
  }
  // No credentials could be found. Raised before any request, and not an API error.
  if (error instanceof Anthropic.CredentialsError) return "authentication";
  // The SDK reports a connection lost mid-stream as a plain error.
  return "connection";
}

/** Removes the given secrets, and anything shaped like a provider key, from a message. */
function redact(message: string, secrets: readonly string[]): string {
  let safe = message.replace(KEY_SHAPED, "[redacted]");
  for (const secret of secrets) {
    if (secret !== "") safe = safe.replaceAll(secret, "[redacted]");
  }
  return safe;
}

export function failureOf(
  error: unknown,
  secrets: readonly string[] = [],
): { reason: ProviderFailureReason; message: string } {
  const raw = (error instanceof Error ? error.message : String(error ?? "")) || "no error message";
  const safe = redact(raw, secrets);
  return {
    reason: reasonOf(error),
    message:
      safe.length > MAX_MESSAGE_CHARS ? `${safe.slice(0, MAX_MESSAGE_CHARS)}… [truncated]` : safe,
  };
}
