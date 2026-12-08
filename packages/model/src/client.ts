import type { ModelConfig } from "./config.ts";
import { type ModelPrice, PRICES, priceOf } from "./prices.ts";
import type { Provider } from "./provider.ts";
import type { Effort, ModelRequest, ModelResult, Tier } from "./types.ts";

export interface ModelClientOptions {
  /** By name, as the configuration refers to them. */
  providers: Record<string, Provider>;
  config: ModelConfig;
  /** Defaults to the published prices. A model that is not in the table cannot be configured. */
  prices?: Readonly<Record<string, ModelPrice>>;
}

export interface ModelClient {
  call(request: ModelRequest): Promise<ModelResult<string>>;
}

/** A tier with its provider and its price found, so a call never has to look one up and fail. */
interface ResolvedTier {
  provider: Provider;
  model: string;
  effort: Effort;
  price: ModelPrice;
}

function resolveTiers(options: ModelClientOptions): Record<Tier, ResolvedTier> {
  const resolve = (tier: Tier): ResolvedTier => {
    const { provider: name, model, effort } = options.config.tiers[tier];
    const provider = options.providers[name];
    if (!provider) {
      throw new Error(`tier "${tier}" uses the provider "${name}", which was not supplied`);
    }
    // No price, no call: a model that cannot be priced cannot be capped.
    const price = priceOf(model, options.prices ?? PRICES);
    if (!price) {
      throw new Error(`tier "${tier}" uses the model "${model}", which has no price`);
    }
    return { provider, model, effort, price };
  };
  return { small: resolve("small"), mid: resolve("mid"), top: resolve("top") };
}

/**
 * Creates the one object every model call goes through. A configuration that
 * could not work is rejected here, when the client is made, and not later in
 * the middle of a review.
 */
export function createModelClient(options: ModelClientOptions): ModelClient {
  const tiers = resolveTiers(options);

  return {
    async call(request) {
      const tier = tiers[request.tier];
      const { provider } = tier;

      const response = await provider.send({
        model: tier.model,
        effort: tier.effort,
        system: request.system,
        messages: request.messages,
        tools: request.tools ?? [],
        output: null,
        maxOutputTokens: request.maxOutputTokens,
        cache: request.cache ?? "prefix",
        signal: request.signal,
      });
      if (response.kind !== "message") throw new Error(`not handled yet: ${response.kind}`);

      const text = response.message.content
        .flatMap((block) => (block.kind === "text" ? [block.text] : []))
        .join("");
      return {
        kind: "completed",
        output: text,
        message: response.message,
        usage: { ...response.usage, model: tier.model, costUsd: 0, durationMs: 0 },
      };
    },
  };
}
