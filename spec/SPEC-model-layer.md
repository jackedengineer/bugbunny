# Spec: model-layer — V1

**Status:** written on 2026-12-08. The owner asked for the spec and the build in one go, so this was not reviewed before building began. The eight items under [Decisions](#decisions) are the author's recommendations, each open for the owner to overturn. **Built** on 2026-12-08 except the live check, which needs a model key and has not been run; see [As built](#as-built) · **Module id:** `model-layer` · **Depends on:** nothing (it uses the `UsageRecord` contract in `packages/shared`)

## Assumptions

Correct any of these; the spec is written on top of them.

1. The module lives in `packages/model` as `@bugbunny/model`, one package per module as before.
2. It makes single model calls. The loop that runs tools and calls again belongs to `review-agents`, as the capability map says. This module must make that loop easy to write correctly, and no more.
3. It knows nothing about reviews, findings or flows. `review-agents` and `qa-runner` both build on it.
4. The first provider is Anthropic, through the official TypeScript SDK (`@anthropic-ai/sdk`, 1.18 at the time of writing), on the Messages API. ADR-0002 already decided that the loop is ours and the SDK is the transport.
5. The customer's own key pays for every call. The key reaches the SDK from the environment (`ANTHROPIC_API_KEY`) or from whoever constructs the client; this module never stores it.
6. Text and tool calls only. Images and documents arrive with `qa-runner`.
7. Model ids, prices and API behaviour are taken from Anthropic's published reference as of 2026-11-03, not from memory. Where the reference and the installed SDK disagree, the installed SDK's types win and the difference is written down.
8. No test makes a network call. One script does, by hand, with a real key.

## Objective

Give every other module one way to call a model that is **typed, priced, capped and observable**, so that the two things the owner cares about most are properties of the code and not of anyone's care:

- **Results that can be relied on.** A call has six possible outcomes and the caller must handle each. A refusal is never mistaken for "nothing to report". Output that was asked to match a schema either matches it or is a failure. Nothing is parsed from prose.
- **Spend that cannot run away.** Every call is priced before it is sent. A call that could take the run over its limit is not sent. What was spent, on which stage and which model, is in every report.

**Who uses it**

- `review-agents` builds the agent loop, the finders and the verifier on it.
- `eval-harness` reads its usage records for cost per case.
- `qa-runner` builds its own loop on it later.

**Why it is a separate module.** Pricing, the budget and refusal handling are the same for a finder, a verifier and a browser agent. A mistake in any of them is a wrong bill or a wrong verdict, so they are built once and tested without a model in the loop.

**What success looks like.** A caller writes `client.call(request)`, switches on the result, and cannot forget a case. A property test shows that no sequence of calls spends more than the limit. One command, run by hand with a real key, shows that the prices, the token accounting and the cost bound hold against the live API.

## Tech Stack

| Piece        | Choice                                                                                                                      |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Language     | TypeScript 7.0, strict, erasable syntax only; run directly by Node 22.18 or later                                           |
| Validation   | zod 4, at the boundaries: configuration, and everything a model returns                                                     |
| Provider SDK | `@anthropic-ai/sdk` ^1.18 (new runtime dependency). It brings `@opentelemetry/api`, `standardwebhooks`, `json-schema-to-ts` |
| Transport    | `client.messages.stream(...).finalMessage()` for every call                                                                 |
| Tests        | Vitest 5. The adapter is tested by running the real SDK against recorded HTTP responses through its `fetch` option          |
| Lint, format | Biome 2.6                                                                                                                   |

## Commands

```bash
pnpm vitest run packages/model
```

```bash
pnpm test:coverage
```

```bash
pnpm model:smoke
```

The last one calls the live API with a real key and costs a fraction of a cent. It is never run by CI.

## Project Structure

```
packages/shared/src/
  run.ts                    UsageRecord gains cacheWriteInputTokens

packages/model/src/
  index.ts                  the public surface
  types.ts                  Message, ContentBlock, ToolDefinition, ModelRequest, ModelResult, CallUsage
  config.ts                 ModelConfig: which model and effort each tier uses
  prices.ts                 the price table and the cost of a call
  bound.ts                  the worst-case cost of a request
  schema.ts                 a zod schema as the JSON schema a provider is sent
  budget.ts                 the per-run spending limit: reserve, then settle
  ledger.ts                 usage records per stage, tier and model
  client.ts                 createModelClient: the one path every call takes
  provider.ts               Provider: what an adapter for a model vendor implements
  anthropic/
    provider.ts             the adapter over the official SDK
    request.ts              our request -> the SDK's parameters
    response.ts             the SDK's message -> our response
    errors.ts               the SDK's error classes -> our failure reasons
  testing/
    fake-provider.ts        a scripted provider, exported for other modules' tests
    replay-fetch.ts         serves recorded HTTP responses to the real SDK
    recordings/             the recorded responses
  smoke.ts                  the live check
```

## Interfaces at the boundary

These are the contracts other modules depend on. Changing one after approval is an ask-first change.

```ts
/** A role, not a model. Configuration decides which model plays it. */
export type Tier = "small" | "mid" | "top";

/** What can appear in a conversation. Each role can hold only what it can legally say. */
export type UserBlock =
  | { kind: "text"; text: string }
  | { kind: "tool-result"; toolCallId: string; content: string; isError: boolean };

export type AssistantBlock =
  | { kind: "text"; text: string }
  | { kind: "tool-call"; id: string; name: string; input: unknown }
  // Something only the provider understands, such as a thinking block. It is
  // never read here; it is sent back exactly as it came.
  | { kind: "opaque"; provider: string; data: unknown };

export type Message =
  | { role: "user"; content: UserBlock[] }
  | { role: "assistant"; content: AssistantBlock[] };

export interface ToolDefinition {
  name: string;
  description: string;
  input: z.ZodType; // sent as a strict JSON schema
}

export interface ModelRequest {
  stage: string; // who is asking; usage is reported under this name
  tier: Tier;
  system: string; // stable instructions; the cached prefix
  messages: Message[]; // append-only: never edit an earlier turn
  tools?: ToolDefinition[];
  maxOutputTokens: number;
  cache?: "prefix" | "conversation" | "off"; // default "prefix"
  signal?: AbortSignal;
}

/** Every way a call can end. There is no seventh. */
export type ModelResult<T> =
  | { kind: "completed"; output: T; message: AssistantMessage; usage: CallUsage }
  | { kind: "tool-calls"; calls: ToolCall[]; message: AssistantMessage; usage: CallUsage }
  | { kind: "truncated"; message: AssistantMessage; usage: CallUsage }
  | { kind: "refused"; category: string | null; usage: CallUsage }
  | { kind: "over-budget"; neededUsd: number; remainingUsd: number }
  | {
      kind: "failed";
      reason: FailureReason;
      retryable: boolean;
      message: string;
      usage: CallUsage | null;
    };

export type FailureReason =
  | "invalid-output" // asked for a schema; got text that does not match it
  | "context-too-large"
  | "unexpected-stop"
  | "authentication"
  | "billing" // no credit, or the account's spend cap is reached
  | "rate-limited"
  | "overloaded"
  | "invalid-request"
  | "server"
  | "connection"
  | "timeout"
  | "aborted"
  | "internal"; // the adapter itself broke

export interface ModelClient {
  /** Returns the model's text. */
  call(request: ModelRequest): Promise<ModelResult<string>>;
  /** Returns a value that parsed against the schema. */
  call<S extends z.ZodType>(
    request: ModelRequest & { output: S },
  ): Promise<ModelResult<z.infer<S>>>;
  /** What has been spent so far, one record per stage, tier and model. */
  usage(): UsageRecord[];
}

export function createModelClient(options: {
  providers: Record<string, Provider>; // by name, as the configuration refers to them
  config: ModelConfig;
  budget: Budget; // required: say what the limit is, or say there is none
  onCall?: (event: CallEvent) => void; // for the trace
  now?: () => Date;
}): ModelClient;

export function createBudget(limit: { limitUsd: number }): Budget;
export function unlimitedBudget(): Budget;

/** What an adapter for a model vendor implements. It holds no policy. */
export interface Provider {
  send(request: ProviderRequest): Promise<ProviderResponse>;
}
```

Four points about these contracts:

- **A request names a tier, never a model.** Which model plays `mid` is one line of configuration, so comparing a cascade of three models with one model at lower effort is a configuration change and not a code change.
- **The assistant's message comes back whole, and goes back whole.** Current models bind their thinking blocks to the conversation and reject a history that was edited. The loop appends `result.message` and never rebuilds it. `opaque` blocks exist so that this module never has to understand them.
- **Tool input is `unknown`.** The model layer delivers the call. Whoever runs the tool parses the input, at the point where it is used.
- **`UsageRecord` gains one field, `cacheWriteInputTokens`.** Writing to the prompt cache costs 1.25 times the input price, so a report that only knows "input" and "cached" cannot explain the bill. `inputTokens` is everything that was sent; `cachedInputTokens` and `cacheWriteInputTokens` are the parts of it that were read from and written to the cache.

## How a call runs

One function, in this order. Each step owns one thing.

1. **Resolve.** The tier becomes a provider, a model and an effort. A model with no price was rejected when the client was created.
2. **Bound.** Work out the most this call could cost: every byte of the request counted as a token, at the dearest rate that could apply, plus `maxOutputTokens` at the output rate.
3. **Reserve.** Ask the budget for that amount. If it is not there, return `over-budget` without sending anything.
4. **Send.** The provider makes the call. It translates and reports; it decides nothing.
5. **Settle.** Price what was actually used, give back the rest of the reservation, add to the ledger.
6. **Interpret.** A refusal is `refused`. A stop for tools is `tool-calls`. If a schema was asked for, the text is parsed against it: a match is `completed`, anything else is `failed`.
7. **Report.** One call event to the observer.

## Code Style

```ts
// prices.ts

/** Money as whole billionths of a dollar, so sums carry no floating-point dust. */
export type NanoUsd = number & { readonly __brand: "NanoUsd" };

/**
 * What a call cost, from what the provider says it used.
 * Each kind of token has its own rate: reading from the cache is cheap,
 * writing to it costs more than not caching at all.
 */
export function costOf(usage: TokenUsage, card: RateCard): NanoUsd {
  return nanoUsd(
    usage.uncachedInputTokens * card.inputPerToken +
      usage.cacheReadInputTokens * card.cacheReadPerToken +
      usage.cacheWriteInputTokens * card.cacheWritePerToken +
      usage.outputTokens * card.outputPerToken,
  );
}
```

- The rules of `review-pipeline` carry over: pure functions over plain data, interfaces and discriminated unions, expected outcomes as return values, named exports, kebab-case files, `.ts` imports, no `any`, no non-null assertions, comments that say why.
- **A result is a discriminated union and every `switch` on it is exhaustive.** A new outcome must fail to compile wherever it is not handled.
- **Money has its own type.** A number of dollars, a number of nano-dollars and a number of tokens cannot be passed for one another.
- **The SDK's types stop at the adapter.** Nothing outside `anthropic/` imports from `@anthropic-ai/sdk`. Inside it, the SDK's own types are used; none are redefined.
- **Errors are classified by class, never by message text.**
- **No retry loop of our own.** The SDK retries what can be retried before a response starts. A failure after that is returned, marked `retryable`, for the caller to decide.

## Testing Strategy

| Concern           | Level       | How                                                                                                                                               |
| ----------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prices            | Unit        | Costs worked out by hand from the published prices, for each default model, each kind of token and both of Haiku's rate cards                     |
| Cost bound        | Unit        | Requests of many shapes; the bound is never below the cost of any usage the request could produce                                                 |
| Budget            | Property    | Random sequences of calls, some at once, against a provider that always uses everything it may: the total never passes the limit                  |
| The call path     | Unit        | A scripted provider: each of the six outcomes, usage records, call events, an observer that throws                                                |
| Structured output | Unit        | Text that matches the schema, text that does not, text that is not JSON, a truncated answer                                                       |
| Anthropic adapter | Integration | The real SDK against recorded HTTP responses. Asserts the request body it sends and the result it returns. An unrecorded request fails the test   |
| Errors            | Integration | Recorded error responses for each status, a dropped connection, an abort                                                                          |
| Secrets           | Unit        | A key planted in the client never appears in a result, an error, a usage record or a call event                                                   |
| The live API      | By hand     | `pnpm model:smoke`: one small call per tier, a tool round trip, a schema, a second call that reads the cache. Checks prices, tokens and the bound |

**What the recordings are.** Until the live check has been run with a key, the recorded responses are written by hand from the documented wire format. That is a proxy, and it is labelled as one. The live check replaces them with real recordings, and that replacement is a task in the plan, not a hope.

**Coverage:** at least 90% of lines in `packages/model/src`, leaving out `testing/` and `smoke.ts`.

Implementation is test-first.

## Boundaries

**Always**

- Price a model before allowing a call to it. No price, no call.
- Return the assistant's message whole and require it back whole.
- Handle `refused` wherever a result is handled. The compiler enforces it.
- Read the provider's usage figures; never estimate what a finished call used.
- Update this spec in the same change when behaviour changes.

**Ask first**

- Changing a default model, a default effort or a price.
- Adding a provider or a runtime dependency.
- Changing a contract in the Interfaces section or in `packages/shared`.

**Never**

- Put a key, or anything derived from one, in a result, an error message, a usage record, a call event or a recording.
- Send a request the reference says the model rejects: sampling parameters, a thinking budget, a forced tool choice, an assistant prefill.
- Treat a refusal, a truncation or a parse failure as an answer.
- Make a network call from a test.
- Edit a recorded response to make a test pass.

## Success Criteria

Each is a test or a measurable check.

**The call path**

1. `call()` ends in exactly one of six outcomes: `completed`, `tool-calls`, `truncated`, `refused`, `over-budget`, `failed`. It does not throw for anything a provider, a model or a budget does.
2. A request names a tier. Creating a client fails if any tier's model has no entry in the price table, or names a provider that was not supplied.
3. With no schema, a completed call returns the model's text. With a schema, it returns a value that parsed against it. Text that is not JSON, or does not match, is `failed` with reason `invalid-output`, and what was spent is still reported.
4. The assistant message a call returns can be appended to the conversation and sent on the next call unchanged, including blocks this module does not interpret.
5. A call cannot be made without a budget: the client takes a limit, or an explicit statement that there is none.

**The Anthropic provider**

6. The request body carries the configured model id, `max_tokens`, the effort under `output_config`, the system prompt, each tool with `strict: true` and a schema that forbids extra properties, and the output format when a schema is given.
7. The request body never carries a sampling parameter, a thinking budget, a forced tool choice or an assistant prefill.
8. Caching follows the request: `prefix` marks the end of the system prompt; `conversation` adds automatic caching of the growing tail; `off` marks nothing.
9. Usage is read from the response as uncached, cache-read, cache-write and output tokens. The input total is the sum of the first three.
10. `stop_reason: "refusal"` becomes `refused` with its category, which may be null. Its content is never returned as an answer.
11. `end_turn` becomes `completed`, `tool_use` becomes `tool-calls` with each call's id, name and input, `max_tokens` becomes `truncated`, `model_context_window_exceeded` becomes `failed` with `context-too-large`, and any other stop reason becomes `failed` with `unexpected-stop`.
12. A thinking block in a response comes back as an `opaque` block and, sent again, reaches the API byte for byte as it arrived.
13. SDK errors become failure reasons by their class: 401, 403 and missing credentials `authentication`; 402 and the 429 that is the account's spend cap `billing`; any other 429 `rate-limited`; 529 `overloaded`; 400, 404, 413 and 422 `invalid-request`; other 5xx `server`; a dropped connection `connection`; a timeout `timeout`. An error raised inside a stream, which has no HTTP status, is classified by the API's error type. Rate limits, overloads, server errors, dropped connections and timeouts are marked retryable; the rest are not.
14. Firing the abort signal cancels the request, and the result is `failed` with `aborted`.
15. A key given to the client appears in no result, error message, usage record or call event.

**Money**

16. The cost of a call is computed in whole nano-dollars from its four token counts, each at its own rate. Hand-worked examples pass for Claude Haiku 5.5, Claude Sonnet 5.5 and Claude Opus 5.5.
17. Claude Haiku 5.5 is priced on its low rate card when the prompt is 100,000 tokens or fewer and on its high rate card above that, for every token of the call.
18. The worst-case cost of a request is never less than the cost of any response that request could receive: no more input tokens than the request has bytes plus a stated overhead, no more output tokens than `maxOutputTokens`, at the dearest rate that could apply.
19. A call whose worst-case cost is more than the budget has left is not sent. The result is `over-budget`, naming what was needed and what was left.
20. Over any sequence of calls, including calls in flight at once, the total spent never exceeds the limit.
21. A call that fails or is refused after using tokens is charged for them. A call that breaks after its answer has begun is charged for the input it used and for its whole output allowance, since what it generated cannot be known: the budget never records less than was really spent.

**Reporting**

22. `usage()` returns one `UsageRecord` per stage, tier and model, with calls, input, cache-read, cache-write and output tokens and cost. The records add up to the calls that were made.
23. Every call that reaches a provider, and every call stopped by the budget, sends one event to the observer: stage, tier, model, outcome, tokens, cost and duration. An observer that throws does not change the result.
24. `packages/pipeline` adds up cache-write tokens when it sums usage records.

**Proof**

25. No test makes a network call. The adapter's tests run the real SDK against recorded responses, and a request with no recording fails the test.
26. `pnpm model:smoke`, run with a real key, makes one call on each tier, a tool round trip, a schema-constrained call and a repeated call that reads the cache. For each it checks that the bound of criterion 18 held, that the cost matches the usage at the published prices, and prints what the run cost. Its result is recorded in an experiment entry.
27. Lint, typecheck and tests pass in CI, with at least 90% line coverage of `packages/model/src` outside `testing/` and `smoke.ts`.

## Out of Scope (Deferred)

- **The agent loop, finders, the verifier, prompts.** Belong to `review-agents`.
- **A second real provider.** The seam is built and exercised by the fake provider. A second vendor's adapter waits until `eval-harness` can measure whether a verifier from another model family finds more (Decision 1).
- **Rerouting a refused call to another model.** V1 returns the refusal (Decision 2, ADR-0008).
- **Retrying a call that failed mid-response.** The result says whether it is retryable. A policy waits for a measured failure rate.
- **Exact token counts before a call.** The bound uses bytes, which is safe and loose. The `count_tokens` endpoint is exact and costs a round trip per call; it waits until the looseness is shown to cost something.
- **An estimate of a whole run's cost before it starts,** and budgets by depth. They need to know what a run is, so they belong to `review-agents`, built on `budget.remaining()`.
- **The Batch API.** Half price, but an agent's turns wait on tool results, so it fits single calls only.
- **Images and documents.** Arrive with `qa-runner`, with their own cost bound.
- **The one-hour cache lifetime, fast mode, compaction, context editing.** None is needed for a review that lasts minutes.
- **The model proxy for hosted use.** Belongs to `hosted-reviewer`. The SDK already honours a base URL.
- **OpenTelemetry export.** The call event carries the same facts; exporting them is for the hosted product.

## Decisions

The author's recommendations. Each stands until the owner says otherwise.

1. **One real provider in V1.** The research recommended a second model family for the verifier from the start, to answer "Claude reviewing Claude". That needs a second SDK, a second key, and a way to tell whether it helps. Until the eval harness exists there is no such way. The provider interface, the provider-keyed configuration and the opaque blocks are built now so that adding one later touches one directory.
2. **A refused call is returned, not rerouted.** Anthropic's reference recommends opting in to automatic fallback to another model. This spec does not, for V1. The fallback models differ by tier (none at all for Claude Haiku 5.5), they are priced differently from the model that was asked for, and a response that fell back has to be echoed back under special rules. All three complicate the two guarantees this module exists for. A refusal makes the calling stage fail and the review `partial`, which is the honest outcome. ADR-0008 has the detail and what would reopen it.
3. **The budget is enforced by reservation against a worst case.** ADR-0007.
4. **The tiers default to a cascade:** `small` is Claude Haiku 5.5 at low effort, `mid` is Claude Sonnet 5.5 at medium, `top` is Claude Opus 5.5 at high. This is a starting hypothesis. The reference itself advises measuring one capable model at lower effort before building a cascade, because prompt caches are per model. The first eval compares the two.
5. **`UsageRecord` gains `cacheWriteInputTokens`,** defaulting to zero so existing records stay valid.
6. **Every call streams, and there is no retry loop here.** One code path, no HTTP timeouts on long answers.
7. **`@anthropic-ai/sdk` becomes a runtime dependency** of `packages/model` only.
8. **The live check is run by hand and needs a key.** CI stays free.

One call path with thin providers was chosen over a stack of wrappers (a budget wrapper around a ledger wrapper around a client). ADR-0009 records why.

## As built

Where the result differs from, or goes beyond, the text above. Nothing here changes a decision that is the owner's.

1. **The live check has not been run.** Criterion 26 is unproven. The script exists (`pnpm model:smoke`) and stops cleanly without a key, but this build environment has no model key and cannot be given one mid-session. Until it runs, the sixteen recordings the adapter is tested against are hand-written from the documented wire format, each file says so, and three things rest on the reference alone: that a token is never less than a byte, that the API accepts an assistant turn whose text and tool calls were re-serialised from their fields, and that the cache is read as expected.
2. **Two failure reasons were added:** `internal`, for a provider adapter that throws, and `billing`, for an account that cannot pay. The second matters because the API reports its monthly spend cap as a 429, which would otherwise look like a rate limit worth retrying.
3. **A call that breaks mid-stream is charged its worst case on output** (criterion 21, reworded). As first built it was charged nothing, which would have let a loop retrying through an overload spend past the limit unseen.
4. **Missing credentials are an authentication failure.** The SDK raises its own error class for this before any request. Found by running the live check with no key.
5. **The key travels as a bearer token,** and the API version sent is `2026-10-21`. Both are the SDK's choices at 1.18; a test had assumed an `x-api-key` header from memory and was wrong. The tests assert that the key is in exactly one header and nowhere else.
6. **Tool and output schemas go through the SDK's own transform,** which moves the constraints a strict schema cannot hold into the field's description. The cost bound counts a schema twice to cover that.
7. **The cost bound lives in `bound.ts`** with a small `schema.ts`, not in `prices.ts`.
8. **The scripted provider can answer every call from one function,** which the thirty-calls-at-once test uses.
9. **A call cancelled before it begins is not sent** and is reported as `aborted`.

## Open Questions

None that block the build. The owner's answers to the Decisions above are welcome at any time.
