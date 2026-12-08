import { describe, expect, it } from "vitest";
import { createModelClient } from "./client.ts";
import { DEFAULT_CONFIG, ModelConfig } from "./config.ts";
import { createFakeProvider } from "./testing/fake-provider.ts";

const { small, mid, top } = DEFAULT_CONFIG.tiers;

describe("ModelConfig", () => {
  it("defaults to a cheap model that sorts, a middle one that reads and a dear one that rules", () => {
    expect(DEFAULT_CONFIG.tiers).toEqual({
      small: { provider: "anthropic", model: "claude-haiku-5-5", effort: "low" },
      mid: { provider: "anthropic", model: "claude-sonnet-5-5", effort: "medium" },
      top: { provider: "anthropic", model: "claude-opus-5-5", effort: "high" },
    });
    expect(ModelConfig.parse(DEFAULT_CONFIG)).toEqual(DEFAULT_CONFIG);
  });

  it("lets one model play every tier, which is how a single-model setup is expressed", () => {
    const one = { provider: "anthropic", model: "claude-opus-5-5", effort: "low" };

    expect(ModelConfig.safeParse({ tiers: { small: one, mid: one, top: one } }).success).toBe(true);
  });

  it.each([
    ["a missing tier", { tiers: { small, mid } }],
    [
      "an effort that does not exist",
      { tiers: { small, mid, top: { ...top, effort: "extreme" } } },
    ],
    ["an empty model name", { tiers: { small, mid: { ...mid, model: "" }, top } }],
    ["a tier that is not one of the three", { tiers: { small, mid, top, huge: top } }],
  ])("rejects %s", (_label, config) => {
    expect(ModelConfig.safeParse(config).success).toBe(false);
  });
});

describe("creating a client", () => {
  it("fails, naming the tier, when a tier asks for a provider that was not supplied", () => {
    const fake = createFakeProvider([]);
    const config = ModelConfig.parse({
      tiers: { small, mid, top: { ...top, provider: "other-vendor" } },
    });

    expect(() => createModelClient({ providers: { anthropic: fake.provider }, config })).toThrow(
      /tier "top".*other-vendor/,
    );
  });
});
