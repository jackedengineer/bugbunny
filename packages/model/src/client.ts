import type { UsageRecord } from "@bugbunny/shared";
import type { z } from "zod";
import { worstCaseCost } from "./bound.ts";
import type { Budget } from "./budget.ts";
import type { ModelConfig } from "./config.ts";
import { createLedger } from "./ledger.ts";
import {
  costOf,
  type ModelPrice,
  type NanoUsd,
  nanoToUsd,
  nanoUsd,
  PRICES,
  priceOf,
  promptTokens,
} from "./prices.ts";
import type { Provider, ProviderRequest, ProviderResponse } from "./provider.ts";
import {
  type AssistantMessage,
  type CallUsage,
  type Effort,
  type ModelRequest,
  type ModelResult,
  RETRYABLE,
  type Tier,
  type TokenUsage,
  type ToolCall,
} from "./types.ts";

/** What an observer is told about one call. Enough to explain a bill without the conversation. */
export interface CallEvent {
  stage: string;
  tier: Tier;
  model: string;
  outcome: ModelResult<unknown>["kind"];
  /** The category of a refusal or the reason for a failure. Null otherwise. */
  detail: string | null;
  /** Null when nothing was billed: the call was not sent, or failed before using tokens. */
  usage: TokenUsage | null;
  costUsd: number;
  /** The share of the prompt that was read from the cache, from 0 to 1. */
  cacheReadShare: number | null;
  durationMs: number;
}

export interface ModelClientOptions {
  /** By name, as the configuration refers to them. */
  providers: Record<string, Provider>;
  config: ModelConfig;
  /** Required: a limit from `createBudget`, or `unlimitedBudget()` to say there is none. */
  budget: Budget;
  /** Defaults to the published prices. A model that is not in the table cannot be configured. */
  prices?: Readonly<Record<string, ModelPrice>>;
  /** Told about every call, including those the budget stopped. For the trace. */
  onCall?: (event: CallEvent) => void;
  now?: () => Date;
}

export interface ModelClient {
  /**
   * Makes one model call and returns a value that parsed against `output`.
   * An answer that does not match the schema is a failure, never a value.
   */
  call<S extends z.ZodType>(
    request: ModelRequest & { output: S },
  ): Promise<ModelResult<z.infer<S>>>;
  /** Makes one model call and returns the model's text. */
  call(request: ModelRequest): Promise<ModelResult<string>>;
  /** What has been spent so far: one record per stage, tier and model. */
  usage(): UsageRecord[];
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

function textOf(message: AssistantMessage): string {
  return message.content.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("");
}

function toolCallsOf(message: AssistantMessage): ToolCall[] {
  return message.content.flatMap((block) =>
    block.kind === "tool-call" ? [{ id: block.id, name: block.name, input: block.input }] : [],
  );
}

/** What reading a finished answer gives: the value the caller asked for, or why it is not one. */
type Read<T> = { ok: true; value: T } | { ok: false; problem: string };

const asText = (text: string): Read<string> => ({ ok: true, value: text });

/**
 * Reads an answer that was asked to match a schema. The provider is asked to
 * constrain its output, but that is a request and this is the check: nothing
 * reaches the caller that did not parse.
 */
function parsedWith<S extends z.ZodType>(schema: S): (text: string) => Read<z.infer<S>> {
  return (text) => {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, problem: "the answer is not JSON" };
    }
    const parsed = schema.safeParse(json);
    if (parsed.success) return { ok: true, value: parsed.data };
    // Name the fields, not the values: what a model wrote does not belong in an error message.
    const fields = [
      ...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "answer")),
    ];
    return { ok: false, problem: `the answer does not match the schema at: ${fields.join(", ")}` };
  };
}

/** Turns what a provider reported into one of the outcomes a caller handles. */
function interpret<T>(
  response: ProviderResponse,
  priced: (tokens: TokenUsage) => CallUsage,
  read: (text: string) => Read<T>,
): ModelResult<T> {
  switch (response.kind) {
    case "refused":
      return { kind: "refused", category: response.category, usage: priced(response.usage) };
    case "failed":
      return {
        kind: "failed",
        reason: response.reason,
        retryable: RETRYABLE[response.reason],
        message: response.message,
        usage: response.usage ? priced(response.usage) : null,
      };
    case "message": {
      const { message } = response;
      const usage = priced(response.usage);
      if (response.stop === "max-tokens") return { kind: "truncated", message, usage };
      if (response.stop === "end") {
        const answer = read(textOf(message));
        if (answer.ok) return { kind: "completed", output: answer.value, message, usage };
        return {
          kind: "failed",
          reason: "invalid-output",
          retryable: RETRYABLE["invalid-output"],
          message: answer.problem,
          usage,
        };
      }

      const calls = toolCallsOf(message);
      if (calls.length > 0) return { kind: "tool-calls", calls, message, usage };
      return {
        kind: "failed",
        reason: "unexpected-stop",
        retryable: RETRYABLE["unexpected-stop"],
        message: "the provider said the model asked for tools, but its message names none",
        usage,
      };
    }
    default: {
      const unhandled: never = response;
      return unhandled;
    }
  }
}

function detailOf(result: ModelResult<unknown>): string | null {
  if (result.kind === "refused") return result.category;
  if (result.kind === "failed") return result.reason;
  return null;
}

/**
 * Creates the one object every model call goes through (ADR-0009). A
 * configuration that could not work is rejected here, when the client is
 * made, and not later in the middle of a review.
 */
export function createModelClient(options: ModelClientOptions): ModelClient {
  const { budget } = options;
  // The type requires a budget. This is for a caller the compiler did not check:
  // without it the first call would fail in a way that looks like a model's fault.
  if (!budget) {
    throw new Error(
      "a model client needs a budget: a limit, or unlimitedBudget() to say there is none",
    );
  }
  const tiers = resolveTiers(options);
  const ledger = createLedger();
  const now = options.now ?? (() => new Date());

  /**
   * The one path a call takes. `read` turns a finished answer into the value
   * the caller asked for, so the same path serves text and schemas alike.
   */
  async function run<T>(
    request: ModelRequest,
    output: z.ZodType | null,
    read: (text: string) => Read<T>,
  ): Promise<ModelResult<T>> {
    const tier = tiers[request.tier];
    const startedAt = now().getTime();

    /** Tells the observer, then hands the result back. Every path out of a call goes through here. */
    const finish = (
      result: ModelResult<T>,
      tokens: TokenUsage | null,
      cost: NanoUsd,
      durationMs: number,
    ): ModelResult<T> => {
      const prompt = tokens ? promptTokens(tokens) : 0;
      try {
        options.onCall?.({
          stage: request.stage,
          tier: request.tier,
          model: tier.model,
          outcome: result.kind,
          detail: detailOf(result),
          usage: tokens,
          costUsd: nanoToUsd(cost),
          cacheReadShare: tokens && prompt > 0 ? tokens.cacheReadInputTokens / prompt : null,
          durationMs,
        });
      } catch {
        // An observer is told what happened. It must never change it.
      }
      return result;
    };
    const unsent = (result: ModelResult<T>) =>
      finish(result, null, nanoUsd(0), now().getTime() - startedAt);

    if (request.signal?.aborted) {
      return unsent({
        kind: "failed",
        reason: "aborted",
        retryable: RETRYABLE.aborted,
        message: "the call was cancelled before it was sent",
        usage: null,
      });
    }

    // Resolve: every choice is made here, so the provider only translates.
    const sent: ProviderRequest = {
      model: tier.model,
      effort: tier.effort,
      system: request.system,
      messages: request.messages,
      tools: request.tools ?? [],
      output,
      maxOutputTokens: request.maxOutputTokens,
      cache: request.cache ?? "prefix",
      signal: request.signal,
    };

    // Bound and reserve: a call that could take the run past its limit is not sent.
    const most = worstCaseCost(sent, tier.price);
    const reservation = budget.reserve(most);
    if (!reservation) {
      return unsent({
        kind: "over-budget",
        neededUsd: nanoToUsd(most),
        remainingUsd: nanoToUsd(budget.remaining() ?? nanoUsd(0)),
      });
    }

    // Send. A provider should report its failures; one that throws is a bug
    // in the adapter, and still must not take the caller down with it.
    let response: ProviderResponse;
    try {
      response = await tier.provider.send(sent);
    } catch (error) {
      response = {
        kind: "failed",
        reason: "internal",
        message: error instanceof Error ? error.message : String(error),
        usage: null,
      };
    }
    const durationMs = now().getTime() - startedAt;

    // Settle: charge what was really used, whatever became of the call.
    const tokens = response.usage;
    const cost = tokens ? costOf(tokens, tier.price) : nanoUsd(0);
    budget.settle(reservation, cost);
    if (tokens) {
      ledger.record({
        stage: request.stage,
        tier: request.tier,
        model: tier.model,
        usage: tokens,
        cost,
      });
    }

    // Interpret and report.
    const priced = (used: TokenUsage): CallUsage => ({
      ...used,
      model: tier.model,
      costUsd: nanoToUsd(cost),
      durationMs,
    });
    return finish(interpret(response, priced, read), tokens, cost, durationMs);
  }

  function call<S extends z.ZodType>(
    request: ModelRequest & { output: S },
  ): Promise<ModelResult<z.infer<S>>>;
  function call(request: ModelRequest): Promise<ModelResult<string>>;
  function call(request: ModelRequest & { output?: z.ZodType }): Promise<ModelResult<unknown>> {
    return request.output
      ? run(request, request.output, parsedWith(request.output))
      : run(request, null, asText);
  }

  return { call, usage: () => ledger.records() };
}
