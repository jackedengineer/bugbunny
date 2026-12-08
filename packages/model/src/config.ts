import { z } from "zod";
import { EFFORTS } from "./types.ts";

/** Which model plays a tier, and how hard it is asked to think. */
export const TierConfig = z.strictObject({
  /** The name of a provider given to the client. */
  provider: z.string().min(1),
  model: z.string().min(1),
  effort: z.enum(EFFORTS),
});
export type TierConfig = z.infer<typeof TierConfig>;

/**
 * Every tier must be configured, and there are no others: a request can only
 * name a tier that is guaranteed to resolve.
 */
export const ModelConfig = z.strictObject({
  tiers: z.strictObject({ small: TierConfig, mid: TierConfig, top: TierConfig }),
});
export type ModelConfig = z.infer<typeof ModelConfig>;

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
