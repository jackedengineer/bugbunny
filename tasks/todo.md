# Tasks: model-layer V1

Plan: `tasks/plan.md` · Spec: `spec/SPEC-model-layer.md` · "SC n" refers to the spec's numbered success criteria.

**Every task** is done test-first and ends with all three of these passing, in addition to its own verification:

```bash
pnpm lint
```

```bash
pnpm typecheck
```

```bash
pnpm test
```

Paths are under `packages/model/src/` unless they start with `packages/` or are root files.

---

## Phase 1: Foundation and walking skeleton

## Task 1: Package, dependency and a call that returns

**Description:** Create `@bugbunny/model` with the official SDK as its one new runtime dependency, and a walking skeleton: a client that sends a request to a scripted provider and returns a typed result.

**Acceptance criteria:**

- [x] `packages/model` exists as a workspace package, typechecks, and is covered by the root test and coverage configuration with a 90% line floor
- [x] `createModelClient(...).call(request)` returns `completed` with the text a scripted provider was told to answer with
- [x] A scripted provider is exported from `@bugbunny/model/testing`

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/model`
- [x] Manual check: `pnpm install --frozen-lockfile` succeeds from a clean tree

**Dependencies:** None

**Files likely touched:** `packages/model/package.json`, `packages/model/tsconfig.json`, `index.ts`, `client.ts`, `provider.ts`, `types.ts`, `testing/fake-provider.ts`, `vitest.config.ts`, `pnpm-lock.yaml`

**Estimated scope:** Small

## Task 2: Conversation types and configuration

**Description:** Define what a conversation can contain and how a tier becomes a model, so that illegal conversations and unpriced models cannot be written.

**Acceptance criteria:**

- [x] A user message can hold only text and tool results; an assistant message only text, tool calls and opaque blocks. A test of the types proves the wrong combinations do not compile
- [x] `ModelConfig` parses with zod and names a provider, a model and an effort for each of the three tiers. The defaults are Claude Haiku 5.5 at low, Claude Sonnet 5.5 at medium and Claude Opus 5.5 at high
- [x] Creating a client fails, with a message that names the tier, when a tier names a provider that was not supplied (SC 2, first half)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/model/src/config.test.ts packages/model/src/types.test.ts`

**Dependencies:** Task 1

**Files likely touched:** `types.ts`, `config.ts`, `client.ts`, and their tests

**Estimated scope:** Small

## Checkpoint A: a typed call runs end to end

- [x] All tests pass
- [x] A request sent through the client to the scripted provider comes back as a typed result

---

## Phase 2: Money

## Task 3: Price table and the cost of a call

**Description:** Price a call from what the provider says it used.

**Acceptance criteria:**

- [x] Cost is computed in whole nano-dollars from uncached input, cache-read, cache-write and output tokens, each at its own rate (SC 16)
- [x] Hand-worked examples pass for Claude Haiku 5.5, Claude Sonnet 5.5 and Claude Opus 5.5, taken from the published prices
- [x] Claude Haiku 5.5 uses its low rate card for a prompt of 100,000 tokens or fewer and its high card above that, for the whole call (SC 17)
- [x] Creating a client fails when a tier's model has no price (SC 2, second half)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/model/src/prices.test.ts`

**Dependencies:** Task 2

**Files likely touched:** `prices.ts`, `prices.test.ts`, `client.ts`

**Estimated scope:** Small

## Task 4: The worst-case cost of a request

**Description:** Before a call is sent, say the most it could cost.

**Acceptance criteria:**

- [x] The input bound counts every byte of the system prompt, the messages, the tool definitions and the output schema as one token, plus a stated overhead
- [x] The bound uses the dearest rate that could apply: the cache-write rate when caching is on, and the high rate card when the bound passes the threshold
- [x] For generated requests and any usage they could produce, the bound is never below the real cost (SC 18)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/model/src/prices.test.ts`

**Dependencies:** Task 3

**Files likely touched:** `prices.ts`, `prices.test.ts`

**Estimated scope:** Small

## Task 5: The budget

**Description:** The per-run spending limit: reserve before a call, settle after.

**Acceptance criteria:**

- [x] A reservation larger than what remains is refused and changes nothing
- [x] Settling charges the real cost and releases the rest of the reservation
- [x] Over random sequences of reservations and settlements, with several in flight at once, the amount spent never exceeds the limit (SC 20)
- [x] An unlimited budget never refuses and still counts what was spent

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/model/src/budget.test.ts`

**Dependencies:** Task 3

**Files likely touched:** `budget.ts`, `budget.test.ts`

**Estimated scope:** Small

## Task 6: The usage ledger and the shared usage record

**Description:** Report what was spent, per stage, tier and model, in the shape the pipeline already sums.

**Acceptance criteria:**

- [x] `UsageRecord` in `packages/shared` gains `cacheWriteInputTokens`, defaulting to zero; existing records still parse
- [x] The ledger returns one record per stage, tier and model, and the records add up to the calls recorded (SC 22)
- [x] `packages/pipeline` sums cache-write tokens (SC 24)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/model/src/ledger.test.ts packages/shared packages/pipeline/src/review.test.ts`

**Dependencies:** Task 3

**Files likely touched:** `ledger.ts`, `ledger.test.ts`, `packages/shared/src/run.ts`, `packages/pipeline/src/usage.ts`, their tests

**Estimated scope:** Small

## Checkpoint B: the limit holds

- [x] All tests pass
- [x] The property test shows that no sequence of calls spends more than the limit

---

## Phase 3: The call path

## Task 7: The six outcomes, call events and the budget in the path

**Description:** Complete `call`: resolve, bound, reserve, send, settle, interpret, report.

**Acceptance criteria:**

- [x] Each of `completed`, `tool-calls`, `truncated`, `refused` and `failed` is returned for the provider response that means it, and `call` does not throw when a provider does (SC 1)
- [x] A call whose worst-case cost is more than the budget has left is not sent, and the result is `over-budget` with what was needed and what was left (SC 19)
- [x] A failed or refused call that used tokens is charged for them (SC 21)
- [x] With calls in flight at once against a provider that uses everything it may, the total spent never exceeds the limit (SC 20, through the client)
- [x] Every call sends one event to the observer, including calls the budget stopped; an observer that throws does not change the result (SC 23)
- [x] A client cannot be created without a budget (SC 5)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/model/src/client.test.ts`

**Dependencies:** Tasks 4, 5, 6

**Files likely touched:** `client.ts`, `client.test.ts`, `testing/fake-provider.ts`

**Estimated scope:** Medium

## Task 8: Structured output

**Description:** When a schema is given, return a value that matches it or a failure.

**Acceptance criteria:**

- [x] With a schema, `completed` carries the parsed value, typed from the schema
- [x] Text that is not JSON, or does not match the schema, is `failed` with `invalid-output`, and its usage is still reported and charged (SC 3)
- [x] With no schema, `completed` carries the text

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/model/src/client.test.ts`

**Dependencies:** Task 7

**Files likely touched:** `client.ts`, `client.test.ts`, `types.ts`

**Estimated scope:** Small

## Checkpoint C: everything but the wire

- [x] All tests pass
- [x] With the scripted provider: every outcome, usage records that add up, an over-budget stop, a schema that parses and one that does not

---

## Phase 4: The Anthropic provider

## Task 9: The request the SDK is given

**Description:** Translate a provider request into the SDK's parameters.

**Acceptance criteria:**

- [x] The parameters carry the model id, `max_tokens`, the effort under `output_config`, the system prompt, each tool with `strict: true` and a schema that forbids extra properties, and the output format when a schema is given (SC 6)
- [x] They never carry a sampling parameter, a thinking budget, a forced tool choice or an assistant prefill (SC 7)
- [x] `prefix` marks the end of the system prompt for caching, `conversation` adds automatic caching, `off` marks nothing (SC 8)
- [x] Text, tool calls, tool results and opaque blocks in the conversation are translated; an opaque block from another provider is refused

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/model/src/anthropic/request.test.ts`

**Dependencies:** Task 2

**Files likely touched:** `anthropic/request.ts`, `anthropic/request.test.ts`

**Estimated scope:** Medium

## Task 10: The response, usage and stop reasons

**Description:** Translate the SDK's message into a provider response.

**Acceptance criteria:**

- [x] Usage is read as uncached, cache-read, cache-write and output tokens (SC 9)
- [x] `refusal` becomes `refused` with its category, which may be null, and its content is not returned as an answer (SC 10)
- [x] `end_turn`, `tool_use`, `max_tokens`, `model_context_window_exceeded` and any other stop reason map as the spec says (SC 11)
- [x] A thinking block becomes an opaque block and, translated back by Task 9's code, is identical to what arrived (SC 4, SC 12)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/model/src/anthropic/response.test.ts`

**Dependencies:** Task 9

**Files likely touched:** `anthropic/response.ts`, `anthropic/response.test.ts`

**Estimated scope:** Small

## Task 11: Errors, cancellation and the key

**Description:** Turn everything the SDK can throw into a failure reason, without leaking the key.

**Acceptance criteria:**

- [x] Each SDK error class maps to its failure reason and its retryable flag, by class and never by message text (SC 13)
- [x] An error raised during a stream, which carries no HTTP status, is classified by its error type
- [x] Firing the abort signal gives `failed` with `aborted` (SC 14)
- [x] A key planted in an error message is removed before the message is returned (SC 15)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/model/src/anthropic/errors.test.ts`

**Dependencies:** Task 9

**Files likely touched:** `anthropic/errors.ts`, `anthropic/errors.test.ts`

**Estimated scope:** Small

## Task 12: The real SDK against recorded responses

**Description:** Join the three translations into the provider, and test it by running the real SDK with a `fetch` that serves recordings.

**Acceptance criteria:**

- [x] `createAnthropicProvider` calls `client.messages.stream(...).finalMessage()` and returns a provider response for a text answer, a tool call, a refusal, a truncated answer, and each recorded error
- [x] The tests assert the JSON body the SDK actually sent, for criteria 6, 7 and 8
- [x] A request with no recording fails the test, and no test opens a network connection (SC 25)
- [x] A key given to the provider appears in no result, usage record or call event (SC 15)
- [x] Each recording file says whether it was recorded from the live API or written by hand

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/model/src/anthropic`

**Dependencies:** Tasks 7, 9, 10, 11

**Files likely touched:** `anthropic/provider.ts`, `anthropic/provider.test.ts`, `testing/replay-fetch.ts`, `testing/recordings/*`

**Estimated scope:** Medium

## Checkpoint D: the adapter speaks the documented protocol

- [x] All tests pass
- [x] The real SDK, fed recorded responses, produces every outcome; an unrecorded request fails the test

---

## Phase 5: Proof and close-out

## Task 13: The live check

**Description:** Prove the prices, the token accounting and the cost bound against the real API, and replace the hand-written recordings with real ones.

> **Blocked on a model key (2026-12-08).** The script is written and stops cleanly without a key. This build environment has no key, and one cannot be supplied mid-session: a key for Anthropic's API can only be set as an environment variable in the environment's settings, which a new session picks up. Nothing below is ticked until the script has run against the real API.

**Acceptance criteria:**

- [ ] `pnpm model:smoke` makes one call on each tier, a tool round trip that echoes the assistant's message back, a schema-constrained call, and a repeated call that reads the cache
- [ ] For each call it checks that the bound held against the API's own token count, and that the cost equals the usage at the published prices; it fails loudly if either does not
- [ ] It writes real recordings, with the key and any identifying header removed, and the adapter's tests pass against them
- [ ] The result, with what the run cost, is in `docs/experiments/002-model-layer-live-check.md`

**Verification:**

- [ ] Manual check: `pnpm model:smoke` exits 0 with a real key
- [ ] Tests pass against the new recordings: `pnpm vitest run packages/model/src/anthropic`

**Dependencies:** Task 12, and a model key

**Files likely touched:** `smoke.ts`, `testing/recordings/*`, `package.json`, `docs/experiments/002-model-layer-live-check.md`

**Estimated scope:** Medium

## Task 14: Close-out

**Description:** Bring the documents in line with what was built.

> Done on 2026-12-08 for everything that does not depend on Task 13. When the live check has run, the spec's as-built section, the package README and the recordings need one more pass.

**Acceptance criteria:**

- [x] `packages/model/README.md` maps each of the 27 success criteria to a named test, and the criteria test checks that table as it does the pipeline's
- [x] The spec has an as-built section; the root README, `CLAUDE.md` and the ADR index are current
- [x] The drafts lose what this module built

**Verification:**

- [x] Manual check: every link in the README and the spec resolves

**Dependencies:** Task 13

**Files likely touched:** `packages/model/README.md`, `spec/SPEC-model-layer.md`, `README.md`, `CLAUDE.md`, `docs/adr/README.md`, `docs/drafts/reviewer-core/*`

**Estimated scope:** Small

## Checkpoint: Complete (owner review)

- [ ] All 27 success criteria pass, each mapped to a test
- [ ] The live check has been run with a real key and its result recorded
- [ ] Lint, typecheck, tests and the coverage floor pass in CI
- [ ] **Owner reviews the module and its eight decisions** before the next module spec is written
