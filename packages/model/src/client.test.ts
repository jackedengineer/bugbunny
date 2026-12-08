import { describe, expect, it } from "vitest";
import { createModelClient } from "./client.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import { answer, createFakeProvider } from "./testing/fake-provider.ts";
import type { ModelRequest } from "./types.ts";

function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    stage: "finder:logic",
    tier: "mid",
    system: "You review code.",
    messages: [{ role: "user", content: [{ kind: "text", text: "Is this right?" }] }],
    maxOutputTokens: 1_000,
    ...overrides,
  };
}

describe("a call through the client", () => {
  it("returns the text the model answered with", async () => {
    const fake = createFakeProvider([answer("It is not: the loop stops one short.")]);
    const client = createModelClient({
      providers: { anthropic: fake.provider },
      config: DEFAULT_CONFIG,
    });

    const result = await client.call(request());

    expect(result).toMatchObject({
      kind: "completed",
      output: "It is not: the loop stops one short.",
      message: { role: "assistant" },
    });
  });

  it("sends the provider the model and effort its tier is configured with", async () => {
    const fake = createFakeProvider([answer("ok"), answer("ok")]);
    const client = createModelClient({
      providers: { anthropic: fake.provider },
      config: DEFAULT_CONFIG,
    });

    await client.call(request({ tier: "small" }));
    await client.call(request({ tier: "top", maxOutputTokens: 4_000 }));

    expect(fake.requests.map((sent) => [sent.model, sent.effort, sent.maxOutputTokens])).toEqual([
      ["claude-haiku-5-5", "low", 1_000],
      ["claude-opus-5-5", "high", 4_000],
    ]);
    expect(fake.requests[0]).toMatchObject({
      system: "You review code.",
      messages: [{ role: "user", content: [{ kind: "text", text: "Is this right?" }] }],
      cache: "prefix",
    });
  });
});
