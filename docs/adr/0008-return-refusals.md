# ADR-0008: Return a refused call to the caller; do not reroute it to another model

**Status:** Proposed (the author's recommendation in the `model-layer` spec)
**Date:** 2026-12-08
**Deciders:** Project owner

## Context

Current Claude models run safety classifiers that can decline a request. A decline is a successful response with `stop_reason: "refusal"` and a category such as `cyber`. Reviewing code for security problems sits next to that category. Anthropic's reference says finding vulnerabilities in source code is allowed, and also that benign adjacent work can occasionally be declined.

The reference recommends opting in to server-side fallback: on a decline, the API re-runs the request on another model inside the same call. It asks that code enable this by default and that the user be told, so that they can decline it. This record is that telling.

## Decision

In V1 a refusal is returned as its own outcome, `refused`, with its category. Nothing is retried on another model. The stage that made the call fails, and the review is marked `partial`, with the reason shown.

## Options Considered

### Option A: Server-side fallback, as the reference recommends

| Dimension        | Assessment                                                   |
| ---------------- | ------------------------------------------------------------ |
| Complexity       | High in this design                                          |
| Cost             | The fallback attempt bills at the fallback model's own rates |
| Scalability      | Fine                                                         |
| Team familiarity | Low: a beta surface                                          |

**Pros:** A declined call still gets an answer, in one round trip.
**Cons:**

- It differs by tier. Claude Opus 5.5 can fall back to older Opus models, Claude Sonnet 5.5 only to Claude Sonnet 5, and Claude Haiku 5.5 has no fallback at all. One behaviour would become three.
- It breaks the price bound of ADR-0007. A fallback model has its own rates, some higher than the model that was asked for, and the bill for the call is spread over per-attempt records.
- A response that fell back must be echoed back under special rules about which blocks to keep. The loop's simple rule, "append what came back", would gain exceptions.
- It is a beta feature, behind a header that has already changed twice.

### Option B: Retry on another model ourselves

| Dimension        | Assessment                            |
| ---------------- | ------------------------------------- |
| Complexity       | Medium                                |
| Cost             | A full second call, with a cold cache |
| Scalability      | Fine                                  |
| Team familiarity | High                                  |

**Pros:** Priced and bounded like any other call. Works the same for every tier.
**Cons:** Needs a second model configured per tier and a rule for which categories to retry. Nothing yet says how often it would fire.

### Option C: Return the refusal (chosen)

| Dimension        | Assessment |
| ---------------- | ---------- |
| Complexity       | Lowest     |
| Cost             | None       |
| Scalability      | Fine       |
| Team familiarity | High       |

**Pros:** The two guarantees of the module stay simple. A refusal can never be mistaken for a clean result, because it is a separate case the compiler makes every caller handle.
**Cons:** A declined call produces no finding. If refusals are common on security-heavy code, reviews of exactly the riskiest changes would often be partial.

## Trade-off Analysis

How often a code review is declined is unknown, and it decides everything. If it is rare, A and B are machinery for a case that barely happens. If it is common, B is the better fix because it keeps the price bound. So the decision is to measure first: `refused` outcomes are counted per category in every usage report, and the eval harness will include security-heavy cases.

## Consequences

- Easier: the cost bound, the append-only conversation, and one behaviour for all three tiers.
- Harder: nothing recovers a declined call in V1.
- Revisit if: evals or real use show refusals on more than about 1% of calls, or on any class of change the product must cover. Then build Option B.

## Action Items

1. [ ] Count refusals by category in the call events (`model-layer` task 7)
2. [ ] Put security-heavy cases in the eval sets (`eval-harness`)
