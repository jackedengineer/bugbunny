# @bugbunny/model

The `model-layer` module: one way to call a model that is typed, priced, capped and observable. The spec is [`spec/SPEC-model-layer.md`](../../spec/SPEC-model-layer.md).

It knows nothing about reviews. `review-agents` builds its agent loop on it.

## Use it

```ts
import {
  createAnthropicProvider,
  createBudget,
  createModelClient,
  DEFAULT_CONFIG,
} from "@bugbunny/model";

const client = createModelClient({
  providers: { anthropic: createAnthropicProvider() }, // reads ANTHROPIC_API_KEY
  config: DEFAULT_CONFIG,
  budget: createBudget({ limitUsd: 2 }),
});

const result = await client.call({
  stage: "verifier",
  tier: "top",
  system: "You rule on one claim about a code change.",
  messages: [{ role: "user", content: [{ kind: "text", text: claim }] }],
  maxOutputTokens: 2_000,
  output: Ruling, // a zod schema; leave it out to get text
});

switch (result.kind) {
  case "completed": // result.output matches the schema
  case "tool-calls": // run result.calls, append result.message, then the results
  case "truncated": // the answer hit maxOutputTokens
  case "refused": // the provider declined; this is not "nothing to report"
  case "over-budget": // not sent: it could have cost more than is left
  case "failed": // result.reason, result.retryable
}

client.usage(); // what was spent, per stage, tier and model
```

A request names a tier (`small`, `mid`, `top`), never a model. Which model plays each tier is configuration, so trying one model for everything is a one-line change.

## What a call does

1. **Resolve** the tier to a provider, a model and an effort.
2. **Bound** the most the call could cost: every byte of the request counted as a token, at the dearest rate that could apply, plus the whole output allowance.
3. **Reserve** that amount from the budget. If it is not there, the call is not sent.
4. **Send** through the provider, which only translates.
5. **Settle** to what was really used, and record it.
6. **Interpret** the result into one of six outcomes.
7. **Report** one event to the observer.

Why it is built this way: [ADR-0007](../../docs/adr/0007-hard-budget-by-reservation.md) (the budget), [ADR-0008](../../docs/adr/0008-return-refusals.md) (refusals), [ADR-0009](../../docs/adr/0009-one-call-path.md) (one call path).

## What is where

| File          | What it does                                                                    |
| ------------- | ------------------------------------------------------------------------------- |
| `types.ts`    | The conversation, the request, the six outcomes                                 |
| `config.ts`   | Which model and effort each tier uses                                           |
| `prices.ts`   | The price table and the cost of a call, in whole nano-dollars                   |
| `bound.ts`    | The most a request could cost                                                   |
| `budget.ts`   | The per-run limit: reserve, then settle                                         |
| `ledger.ts`   | Usage records per stage, tier and model                                         |
| `client.ts`   | The one path every call takes                                                   |
| `provider.ts` | What an adapter for a model vendor implements                                   |
| `anthropic/`  | The adapter over the official SDK: request, response, errors                    |
| `testing/`    | A scripted provider for other modules' tests; recorded responses for this one's |
| `smoke.ts`    | The live check                                                                  |

## Testing without a model

```ts
import { answer, createFakeProvider, toolCalls } from "@bugbunny/model/testing";

const fake = createFakeProvider([
  toolCalls([{ id: "1", name: "read_file", input: { path: "a.ts" } }]),
  answer("done"),
]);
```

The Anthropic adapter is tested by running the real SDK with its `fetch` replaced by one that serves recorded responses. No test opens a network connection.

## The live check

```bash
pnpm model:smoke
```

This calls the real API with your key and spends a few cents at most, under a hard budget of $0.50. It checks that the adapter's requests are accepted on every tier, that the cost bound is never below what a call used, that a repeated prefix is read from the cache, and that an assistant turn with thinking goes back unchanged. Add `-- --record` to replace the hand-written recordings with real ones.

**It has not been run yet.** The recordings under `testing/recordings/` are hand-written from the documented wire format, and each file says so. Until the live check passes, criterion 26 is unproven and the adapter is verified against a proxy of the API, not the API.

## Where each success criterion is tested

Every success criterion in the spec, and a test that proves it. File paths are relative to `src/`. `criteria.test.ts` fails if a row names a test that is not there, or if a criterion has no row.

| #   | Criterion                                           | File                                | Test                                                                                               |
| --- | --------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1   | Six outcomes; never throws                          | `client.test.ts`                    | does not throw when a provider does                                                                |
| 1   |                                                     | `types.test.ts`                     | are six, and a refusal is one of its own                                                           |
| 2   | A tier, resolved and priced when the client is made | `config.test.ts`                    | fails, naming the tier, when a tier asks for a provider that was not supplied                      |
| 2   |                                                     | `config.test.ts`                    | fails, naming the model, when a tier's model has no price: no price, no call                       |
| 3   | A schema gives a matching value or a failure        | `client.test.ts`                    | returns a value that parsed against the schema, typed from it                                      |
| 3   |                                                     | `client.test.ts`                    | fails with invalid-output when the answer %s, and still charges for it                             |
| 4   | The assistant's message goes back whole             | `client.test.ts`                    | returns the tools the model asked for, and its whole message to send back                          |
| 4   |                                                     | `anthropic/provider.test.ts`        | sends the assistant's turn back as it came on the next call                                        |
| 5   | No client without a budget                          | `client.test.ts`                    | cannot be made without a budget                                                                    |
| 6   | The request body, as documented                     | `anthropic/provider.test.ts`        | is one streamed POST to the Messages API, in the documented shape                                  |
| 6   |                                                     | `anthropic/request.test.ts`         | carry the model, the output limit, the effort, the system prompt and the conversation              |
| 7   | Nothing the models reject                           | `anthropic/request.test.ts`         | never carry what current models reject                                                             |
| 7   |                                                     | `anthropic/provider.test.ts`        | carries nothing the models reject, with or without a schema                                        |
| 7   |                                                     | `anthropic/request.test.ts`         | refuses %s                                                                                         |
| 8   | Caching follows the request                         | `anthropic/request.test.ts`         | marks the end of the system prompt for `prefix`, and nothing else                                  |
| 8   |                                                     | `anthropic/request.test.ts`         | adds automatic caching of the growing conversation for `conversation`                              |
| 8   |                                                     | `anthropic/request.test.ts`         | marks nothing for `off`                                                                            |
| 9   | Usage as four token counts                          | `anthropic/response.test.ts`        | is read as uncached, cache-read, cache-write and output tokens                                     |
| 9   |                                                     | `anthropic/provider.test.ts`        | reports what was read from and written to the cache                                                |
| 10  | A refusal is a refusal                              | `anthropic/response.test.ts`        | returns a refusal in the %s category as a refusal, without its content                             |
| 10  |                                                     | `anthropic/provider.test.ts`        | is a refusal, with its category and what it cost, when the request was declined                    |
| 11  | Stop reasons                                        | `anthropic/response.test.ts`        | returns a finished answer as a message that ended                                                  |
| 11  |                                                     | `anthropic/response.test.ts`        | returns a request for tools with each call's id, name and input                                    |
| 11  |                                                     | `anthropic/response.test.ts`        | returns an answer cut off at the output limit as such                                              |
| 11  |                                                     | `anthropic/response.test.ts`        | fails, charged, when the conversation no longer fits the model                                     |
| 11  |                                                     | `anthropic/response.test.ts`        | fails with unexpected-stop for a stop reason this adapter never asks for: %s                       |
| 12  | Thinking comes back opaque and returns unchanged    | `anthropic/response.test.ts`        | reach the API again exactly as they arrived, after a round trip through the conversation           |
| 13  | SDK errors become failure reasons, by class         | `anthropic/errors.test.ts`          | %i %s is %s                                                                                        |
| 13  |                                                     | `anthropic/errors.test.ts`          | of type %s is %s                                                                                   |
| 13  |                                                     | `anthropic/provider.test.ts`        | %s is reported as %s, not thrown                                                                   |
| 14  | Cancellation                                        | `anthropic/provider.test.ts`        | stops when the caller cancels, and says so                                                         |
| 14  |                                                     | `client.test.ts`                    | does not send a call that was cancelled before it began                                            |
| 15  | The key appears nowhere                             | `anthropic/provider.test.ts`        | prices a real response, and keeps the key out of everything it returns                             |
| 15  |                                                     | `anthropic/errors.test.ts`          | never carries the key, whether it was given to the client or only looks like one                   |
| 16  | Cost in whole nano-dollars, four rates              | `prices.test.ts`                    | prices Claude Opus 5.5: $4 in, $20 out, $0.20 cache read, $5 cache write                           |
| 16  |                                                     | `prices.test.ts`                    | prices Claude Sonnet 5.5: $2 in, $10 out, $0.10 cache read, $2.50 cache write                      |
| 16  |                                                     | `prices.test.ts`                    | prices Claude Haiku 5.5 on its low card: $0.10 in, $0.50 out, $0.01 cache read, $0.125 cache write |
| 17  | Claude Haiku 5.5's two rate cards                   | `prices.test.ts`                    | uses the low card for a prompt of exactly 100,000 tokens                                           |
| 17  |                                                     | `prices.test.ts`                    | uses the high card, for input and output alike, one token over                                     |
| 18  | The worst case is never below the real cost         | `bound.test.ts`                     | is never below the real cost, for any model, cache mode and split of tokens (seed %i)              |
| 18  |                                                     | `bound.test.ts`                     | counts bytes, not characters, so text in any script is covered                                     |
| 19  | A call that could pass the limit is not sent        | `client.test.ts`                    | does not send a call that could cost more than is left, and says what it needed                    |
| 20  | Spending never passes the limit                     | `budget.test.ts`                    | holds through any order of reservations and settlements (seed %i)                                  |
| 20  |                                                     | `client.test.ts`                    | never spends more than the limit, with thirty calls at once and caching %s                         |
| 21  | Failed and refused calls are charged                | `client.test.ts`                    | charges for a call that was %s after using tokens                                                  |
| 22  | Usage records per stage, tier and model             | `ledger.test.ts`                    | keeps one record per stage, tier and model, in the order each first appeared                       |
| 22  |                                                     | `client.test.ts`                    | keeps a usage record per stage, tier and model that adds up to the calls made                      |
| 23  | One event per call                                  | `client.test.ts`                    | sends the observer one event for each call, whatever became of it                                  |
| 23  |                                                     | `client.test.ts`                    | is not affected by an observer that throws                                                         |
| 24  | The pipeline sums cache-write tokens                | `../../pipeline/src/review.test.ts` | adds up what the stages spent, by stage, tier and model                                            |
| 25  | No test reaches the network                         | `anthropic/provider.test.ts`        | never reaches the network: a request with no recording fails                                       |
| 26  | The live check                                      | `smoke.ts`                          | pnpm model:smoke                                                                                   |
| 27  | CI holds the coverage floor                         | `../../../vitest.config.ts`         | packages/model/src/**                                                                              |
