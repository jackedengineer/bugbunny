import type { Effort, Tier } from "./types.ts";

export interface TierConfig {
  /** The name of a provider given to the client. */
  provider: string;
  model: string;
  effort: Effort;
}

export interface ModelConfig {
  tiers: Record<Tier, TierConfig>;
}

/**
 * A starting hypothesis, not a finding: the cheap model sorts, the middle one
 * reads, the dearest one rules. The first eval compares it with one capable
 * model at lower effort, which keeps a single prompt cache.
 */
export const DEFAULT_CONFIG: ModelConfig = {
  tiers: {
    small: { provider: "anthropic", model: "claude-haiku-5-5", effort: "low" },
    mid: { provider: "anthropic", model: "claude-sonnet-5-5", effort: "medium" },
    top: { provider: "anthropic", model: "claude-opus-5-5", effort: "high" },
  },
};
