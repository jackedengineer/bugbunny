import type { ModelConfig } from "./config.ts";
import type { Provider } from "./provider.ts";
import type { ModelRequest, ModelResult } from "./types.ts";

export interface ModelClientOptions {
  /** By name, as the configuration refers to them. */
  providers: Record<string, Provider>;
  config: ModelConfig;
}

export interface ModelClient {
  call(request: ModelRequest): Promise<ModelResult<string>>;
}

export function createModelClient(options: ModelClientOptions): ModelClient {
  return {
    async call(request) {
      const tier = options.config.tiers[request.tier];
      const provider = options.providers[tier.provider];
      if (!provider) throw new Error(`no provider named ${tier.provider}`);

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
