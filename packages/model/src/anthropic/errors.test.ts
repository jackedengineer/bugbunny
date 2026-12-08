import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { RETRYABLE } from "../types.ts";
import { failureOf } from "./errors.ts";

const headers = new Headers({ "request-id": "req_01" });

/** An error as the SDK builds it from an HTTP response with this status and API error type. */
function apiError(status: number, type: string, extra: Record<string, unknown> = {}): unknown {
  return Anthropic.APIError.generate(
    status,
    { type: "error", error: { type, message: "what the API said", ...extra } },
    undefined,
    headers,
  );
}

/** A key-shaped string, put together here so that none is written out whole in this file. */
const plantedKey = ["sk", "ant", "api03", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6"].join("-");

describe("an SDK error becomes a failure reason, by its class", () => {
  it.each([
    [400, "invalid_request_error", "invalid-request"],
    [404, "not_found_error", "invalid-request"],
    [413, "request_too_large", "invalid-request"],
    [422, "invalid_request_error", "invalid-request"],
    [401, "authentication_error", "authentication"],
    [403, "permission_error", "authentication"],
    [402, "billing_error", "billing"],
    [429, "rate_limit_error", "rate-limited"],
    [529, "overloaded_error", "overloaded"],
    [500, "api_error", "server"],
    [503, "api_error", "server"],
    [408, "timeout_error", "timeout"],
    [504, "timeout_error", "timeout"],
  ] as const)("%i %s is %s", (status, type, reason) => {
    expect(failureOf(apiError(status, type)).reason).toBe(reason);
  });

  it("marks as retryable exactly the failures that trying again could fix", () => {
    const retryable = (status: number, type: string) =>
      RETRYABLE[failureOf(apiError(status, type)).reason];

    expect(retryable(429, "rate_limit_error")).toBe(true);
    expect(retryable(529, "overloaded_error")).toBe(true);
    expect(retryable(500, "api_error")).toBe(true);
    expect(retryable(504, "timeout_error")).toBe(true);
    expect(retryable(400, "invalid_request_error")).toBe(false);
    expect(retryable(401, "authentication_error")).toBe(false);
    expect(retryable(402, "billing_error")).toBe(false);
  });

  it("treats a 429 that is really the monthly spend cap as billing, not as a rate limit", () => {
    // Waiting and retrying cannot help: requests fail until the limit is raised.
    const failure = failureOf(
      apiError(429, "rate_limit_error", {
        details: { error_code: "enforced_spend_limit_reached" },
      }),
    );

    expect(failure.reason).toBe("billing");
    expect(RETRYABLE[failure.reason]).toBe(false);
  });

  it("is a connection failure when the network failed before any response", () => {
    expect(failureOf(new Anthropic.APIConnectionError({ message: "fetch failed" })).reason).toBe(
      "connection",
    );
  });

  it("is a timeout when the request timed out", () => {
    expect(failureOf(new Anthropic.APIConnectionTimeoutError()).reason).toBe("timeout");
  });

  it("is an authentication failure when no credentials could be found at all", () => {
    // Found by running the live check with no key: the SDK raises this before
    // any request, and it is not an API error. Retrying cannot help.
    const failure = failureOf(
      new Anthropic.CredentialsError("Could not resolve authentication method."),
    );

    expect(failure.reason).toBe("authentication");
    expect(RETRYABLE[failure.reason]).toBe(false);
  });

  it("is aborted when the caller cancelled", () => {
    expect(failureOf(new Anthropic.APIUserAbortError()).reason).toBe("aborted");
  });
});

describe("an error raised in the middle of a stream", () => {
  // Such an error carries no HTTP status, so only its type says what it is.
  const streamError = (type: Anthropic.ErrorType | null) =>
    new Anthropic.APIError(
      undefined,
      { type: "error", error: { type, message: "mid-stream" } },
      undefined,
      undefined,
      type,
    );

  it.each([
    ["overloaded_error", "overloaded"],
    ["rate_limit_error", "rate-limited"],
    ["api_error", "server"],
    ["timeout_error", "timeout"],
    ["authentication_error", "authentication"],
    ["permission_error", "authentication"],
    ["billing_error", "billing"],
    ["invalid_request_error", "invalid-request"],
    ["not_found_error", "invalid-request"],
  ] as const)("of type %s is %s", (type, reason) => {
    expect(failureOf(streamError(type)).reason).toBe(reason);
  });

  it("with no type at all is a server failure, which may be tried again", () => {
    expect(failureOf(streamError(null)).reason).toBe("server");
  });
});

describe("anything else that is thrown", () => {
  it.each([
    ["a dropped connection", new TypeError("terminated")],
    ["an SDK error that is not an API error", new Anthropic.AnthropicError("stream ended early")],
    ["something that is not an error", "socket hang up"],
  ])("is a connection failure: %s", (_label, thrown) => {
    // The SDK reports a connection lost mid-stream as a plain error.
    expect(failureOf(thrown).reason).toBe("connection");
  });
});

describe("the message of a failure", () => {
  it("is the SDK's own message", () => {
    expect(failureOf(apiError(400, "invalid_request_error")).message).toContain(
      "what the API said",
    );
  });

  it("never carries the key, whether it was given to the client or only looks like one", () => {
    const leaky = new Anthropic.APIConnectionError({
      message: `could not reach the API with x-api-key ${plantedKey} or with the token tkn-7f3a9c2e`,
    });

    const failure = failureOf(leaky, ["tkn-7f3a9c2e"]);

    expect(failure.message).not.toContain(plantedKey);
    expect(failure.message).not.toContain("tkn-7f3a9c2e");
    expect(failure.message).toContain("[redacted]");
    expect(failure.message).toContain("could not reach the API");
  });

  it("is cut when it is very long, and says so", () => {
    const failure = failureOf(new Anthropic.APIConnectionError({ message: "x".repeat(5_000) }));

    expect(failure.message.length).toBeLessThan(600);
    expect(failure.message.endsWith("… [truncated]")).toBe(true);
  });

  it("is never empty", () => {
    expect(failureOf(new Error("")).message.length).toBeGreaterThan(0);
    expect(failureOf(undefined).message.length).toBeGreaterThan(0);
  });
});
