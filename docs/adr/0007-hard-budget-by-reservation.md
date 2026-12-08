# ADR-0007: Enforce the spending limit by reserving a worst case before each call

**Status:** Proposed (the author's recommendation in the `model-layer` spec; the owner asked for spec and build in one go)
**Date:** 2026-12-08
**Deciders:** Project owner

## Context

The customer's own key pays for every model call, and the owner's first requirement of the model layer is that it cannot cost a fortune. A review runs several agents at once, each making many calls, so a limit checked only after each call can be passed by every call in flight at that moment. The Claude Ship teardown found exactly that: its spend caps can be overshot.

What a call will cost is not known until it returns. The output is bounded by `max_tokens`, which the API enforces. The input is known to us as text but billed in tokens, and counting tokens exactly needs a round trip to the API.

## Decision

Before a call is sent, compute the most it could cost and reserve that amount from the run's budget. If the budget does not hold that much, the call is not sent. When the call returns, charge what it actually used and release the rest.

The worst case is: every byte of the request counted as one input token, plus a fixed overhead for the framing the API adds, at the dearest input rate that could apply (the cache-write rate when caching is on, the high rate card when the bound passes a rate-card threshold), plus `max_tokens` at the output rate.

## Options Considered

### Option A: Check the total after each call

| Dimension        | Assessment |
| ---------------- | ---------- |
| Complexity       | Lowest     |
| Cost             | None       |
| Scalability      | Fine       |
| Team familiarity | High       |

**Pros:** A few lines.
**Cons:** Not a limit. With four finders in flight the overshoot is four calls of unknown size. This is the design the teardown found wanting.

### Option B: Reserve an estimate from characters (about four per token)

| Dimension        | Assessment |
| ---------------- | ---------- |
| Complexity       | Low        |
| Cost             | None       |
| Scalability      | Fine       |
| Team familiarity | High       |

**Pros:** Tight, so little budget sits idle in reservations.
**Cons:** An estimate can be low. Code and non-English text tokenise very differently from prose, so the limit holds on average and not always.

### Option C: Reserve an exact count from the `count_tokens` endpoint

| Dimension        | Assessment                            |
| ---------------- | ------------------------------------- |
| Complexity       | Medium                                |
| Cost             | A second round trip before every call |
| Scalability      | Subject to its own rate limit         |
| Team familiarity | Medium                                |

**Pros:** Exact and tight.
**Cons:** Adds latency to every turn of every agent, and a second way for a call to fail.

### Option D: Reserve an upper bound from bytes (chosen)

| Dimension        | Assessment |
| ---------------- | ---------- |
| Complexity       | Low        |
| Cost             | None       |
| Scalability      | Fine       |
| Team familiarity | High       |

**Pros:** A token is at least one byte of text, so the bound cannot be low. No round trip. The limit becomes a property a test can check: no sequence of calls passes it.
**Cons:** Loose, by three to four times on the input side for code. A reservation is held only while its call is in flight and the excess is returned when it settles, so the looseness costs something only near the limit, where a call that would in fact have fitted may be refused.

## Trade-off Analysis

The requirement is a limit that holds, and only C and D give one. D is chosen over C because its cost is some unused budget at the very end of a run, while C's cost is latency on every call. If measurement shows runs stopping with a meaningful share of the budget unspent, C can replace the byte count behind the same function without touching the budget.

The claim "a token is at least one byte" is checked, not assumed: the live check compares the bound with the API's own count for every request it makes, and fails if the bound is ever lower.

## Consequences

- Easier: stating the guarantee, testing it, and explaining a stopped run ("this call could have cost $0.31 and $0.20 was left").
- Harder: a run may end with a little budget unspent. Images and documents, when they arrive, need a bound of their own, since their tokens are not bytes of text.
- A call that breaks after its answer has begun is charged for its whole output allowance, because what it generated cannot be known. The first build charged it nothing, which broke the guarantee under sustained overload; the rule now is that the budget never records less than was really spent.
- Revisit if: the live check ever finds the bound below the real count, or evals show more than a few percent of budget stranded at the end of runs.

## Action Items

1. [ ] Implement the bound, the budget and the property test (`model-layer` tasks 3 to 5)
2. [ ] Compare the bound with real counts in the live check (task 13)
