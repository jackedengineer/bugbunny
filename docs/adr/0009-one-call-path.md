# ADR-0009: One call path with thin providers, not a stack of wrappers

**Status:** Proposed (the author's recommendation in the `model-layer` spec)
**Date:** 2026-12-08
**Deciders:** Project owner

## Context

A model call needs several things done around it: choosing the model, pricing, the budget, parsing structured output, the usage ledger, the trace event. There will be more than one provider. The question is where each of those things lives.

## Decision

`createModelClient` returns one object whose `call` does all of it in a fixed order: resolve, bound, reserve, send, settle, interpret, report. A provider is a small adapter with one method, `send`, that turns our request into the vendor's and the vendor's response into ours. It holds no policy.

## Options Considered

### Option A: Wrappers around a common interface

Each concern is a wrapper with the same interface as the thing it wraps: a budget wrapper around a ledger wrapper around a parsing wrapper around the provider's client.

| Dimension        | Assessment                              |
| ---------------- | --------------------------------------- |
| Complexity       | Each piece small; the whole hard to see |
| Cost             | None                                    |
| Scalability      | Fine                                    |
| Team familiarity | High                                    |

**Pros:** Each wrapper can be tested alone and left out.
**Cons:** The order of the wrappers is the behaviour, and it is decided wherever the stack is assembled. Budget outside ledger or inside? A reader must trace four layers to learn what a call does. Leaving out the budget wrapper is a silent way to have no limit. Every provider would have to produce the full result type, so each would reimplement parts of the interpretation.

### Option B: One call path, thin providers (chosen)

| Dimension        | Assessment                        |
| ---------------- | --------------------------------- |
| Complexity       | One function of about seven steps |
| Cost             | None                              |
| Scalability      | Fine                              |
| Team familiarity | High                              |

**Pros:** One way to make a call. Each piece of state has one owner: the budget owns the money, the ledger owns the records. The steps are pure functions the path calls, so they are still tested alone. A new provider implements translation only, and gets pricing, the budget and structured output for nothing. The budget cannot be left out, because the client will not be created without one.
**Cons:** A concern cannot be swapped at run time. Nothing needs that.

## Trade-off Analysis

The wrappers buy flexibility in something that should not be flexible: every call must be priced, capped and recorded, in that order. Making the order a property of one function removes a class of mistake and most of the reading.

## Consequences

- Easier: reading what a call does, adding a provider, guaranteeing that no call skips the budget.
- Harder: nothing known.
- Revisit if: a second consumer needs a different order of steps.

## Action Items

1. [ ] Build the call path against the fake provider first (`model-layer` task 7), then the Anthropic adapter (tasks 9 to 12)
