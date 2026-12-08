# Implementation Plan: model-layer V1

Source spec: `spec/SPEC-model-layer.md` (written 2026-12-08; the owner asked for spec and build in one go)

Task details, acceptance criteria and verification steps are in `tasks/todo.md`. The finished plan for `review-pipeline` is in `tasks/archive/`.

## Overview

Build one way to call a model that is typed, priced, capped and observable, in `packages/model`. The work starts with a walking skeleton: a client that takes a request, sends it to a scripted provider and returns a typed result. Money comes next, because the budget is the guarantee the module exists for and needs no provider to test. The call path is then completed against the scripted provider. Only after that is the Anthropic adapter written, as translation and nothing else, and tested by running the real SDK against recorded responses. The last phase proves it against the live API.

## Dependency graph

```
types, configuration
   │
   ├── prices ── cost of a call ── worst-case bound ── budget
   │                                                     │
   ├── ledger (usage records; shared contract change)    │
   │                                                     │
   └── createModelClient ── the call path ───────────────┘
            │        (tested with the scripted provider)
            │
            └── Anthropic provider: request, response, errors
                     │   (tested with the real SDK and recorded responses)
                     │
                     └── live check ── real recordings replace hand-written ones
```

## Architecture Decisions

- **One call path, thin providers.** `call` resolves, bounds, reserves, sends, settles, interprets and reports, in that order. A provider only translates. ADR-0009.
- **A hard limit by reservation.** The most a call could cost is reserved before it is sent and settled to the real cost after. ADR-0007.
- **A refusal is an outcome, not an answer.** It is returned to the caller and never rerouted in V1. ADR-0008.
- **Six outcomes, one union.** Every `switch` on a result is exhaustive, so a new outcome fails to compile where it is not handled.
- **Tiers, not models.** A request names `small`, `mid` or `top`; configuration decides the model and effort.
- **The conversation is append-only.** The assistant's message is returned whole, with provider-only blocks kept opaque, and must be sent back whole.
- **Money is whole nano-dollars with its own type.** No floating-point sums, and dollars, nano-dollars and tokens cannot be confused.
- **The SDK stops at the adapter.** Nothing outside `anthropic/` imports it.
- **Don't mock what can be run.** The adapter's tests run the real SDK through its `fetch` option against recorded responses. A request with no recording fails the test.
- **Hand-written recordings are a proxy and are labelled as one.** The live check replaces them.

## Task List

### Phase 1: Foundation and walking skeleton

- [x] Task 1: Package, dependency and a call that returns
- [x] Task 2: Conversation types and configuration

### Checkpoint A: a typed call runs end to end

- [ ] A request sent through the client to the scripted provider comes back as a typed result; lint, typecheck and tests pass

### Phase 2: Money

- [x] Task 3: Price table and the cost of a call
- [x] Task 4: The worst-case cost of a request
- [ ] Task 5: The budget
- [ ] Task 6: The usage ledger and the shared usage record

### Checkpoint B: the limit holds

- [ ] The property test shows that no sequence of calls spends more than the limit

### Phase 3: The call path

- [ ] Task 7: The six outcomes, call events and the budget in the path
- [ ] Task 8: Structured output

### Checkpoint C: everything but the wire

- [ ] With the scripted provider: every outcome, usage records that add up, an over-budget stop, a schema that parses and one that does not

### Phase 4: The Anthropic provider

- [ ] Task 9: The request the SDK is given
- [ ] Task 10: The response, usage and stop reasons
- [ ] Task 11: Errors, cancellation and the key
- [ ] Task 12: The real SDK against recorded responses

### Checkpoint D: the adapter speaks the documented protocol

- [ ] The real SDK, fed recorded responses, produces every outcome; an unrecorded request fails the test

### Phase 5: Proof and close-out

- [ ] Task 13: The live check
- [ ] Task 14: Close-out

### Checkpoint: Complete (owner review)

- [ ] All 27 success criteria pass, each mapped to a test
- [ ] The live check has been run with a real key and its result recorded
- [ ] Owner reviews the module and its eight decisions

## Success criteria coverage

| Success criteria | Tasks   |
| ---------------- | ------- |
| 1, 2, 5          | 1, 2, 7 |
| 3                | 8       |
| 4, 12            | 2, 10   |
| 6, 7, 8          | 9       |
| 9, 10, 11        | 10      |
| 13, 14, 15       | 11      |
| 16, 17           | 3       |
| 18               | 4       |
| 19, 20, 21       | 5, 7    |
| 22, 24           | 6       |
| 23               | 7       |
| 25               | 12      |
| 26               | 13      |
| 27               | 1, 14   |

## Risks and mitigations

| Risk                                                          | Mitigation                                                                                                                  |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| No model key in the build environment                         | Everything up to Task 12 needs none. Task 13 asks for one. Until then the recordings are hand-written and say so            |
| Hand-written recordings differ from what the API really sends | Written from the documented wire format and the SDK's own types; replaced by real recordings in Task 13                     |
| "A token is at least one byte" is false for some input        | Checked against the API's own count in Task 13 for prose, code, JSON and non-Latin text; the bound carries a fixed overhead |
| Prices change                                                 | One table with the date it was read. A model without a price cannot be called                                               |
| The SDK's behaviour differs from the reference                | The installed SDK's types win; each difference is written into the spec's as-built section                                  |
