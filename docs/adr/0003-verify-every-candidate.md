# ADR-0003: Verify every candidate with a separate agent before posting

**Status:** Accepted (from the blueprint; to be confirmed by experiment 002)
**Date:** 2026-11-24
**Deciders:** Project owner

## Context

Noise is the main reason users abandon review bots. Published accounts say that prompting for fewer comments, few-shot examples and a model-judged severity score did not fix it. What worked for one vendor was suppression learned from weeks of team feedback, which a solo developer never generates. This product must be quiet from the first run.

## Decision

Finders only propose. A verifier agent with a fresh context, which does not see the finder's reasoning, must confirm each candidate before the noise gate. Refuted candidates are never posted.

## Options Considered

### Option A: Post finder output, filtered by self-reported severity and confidence

| Dimension        | Assessment |
| ---------------- | ---------- |
| Complexity       | Low        |
| Cost             | Lowest     |
| Scalability      | Fine       |
| Team familiarity | High       |

**Pros:** Fast and cheap.
**Cons:** A model's confidence in its own claim is weakly related to being right. This is the approach reported to fail.

### Option B: Majority vote across several parallel finder passes

| Dimension        | Assessment                    |
| ---------------- | ----------------------------- |
| Complexity       | Medium                        |
| Cost             | Several times the finder cost |
| Scalability      | Fine                          |
| Team familiarity | Medium                        |

**Pros:** Filters one-off hallucinations.
**Cons:** Expensive. Passes share the same blind spots. One vendor moved away from it.

### Option C: Separate verifier per candidate

| Dimension        | Assessment                                  |
| ---------------- | ------------------------------------------- |
| Complexity       | Medium                                      |
| Cost             | An estimated 20–30% more tokens; unmeasured |
| Scalability      | Fine; candidates verify in parallel         |
| Team familiarity | Medium                                      |

**Pros:** An independent check with a different brief (refute this). Works on day one. Can later be upgraded to a failing test or a runtime probe.
**Cons:** Adds latency and cost. A verifier can wrongly refute a real bug, which lowers recall.

## Trade-off Analysis

Precision is the product, so the design spends tokens on it. The risk is recall lost at the verifier, which is why the eval harness records recall before and after it. If the verifier costs more recall than it removes noise, that shows up in the first comparison.

## Consequences

- Easier: a quiet default without feedback history; a natural place to attach evidence.
- Harder: latency and cost per run; a second prompt to maintain.
- Revisit if: experiment 002 shows recall after verification falling by more than the drop in findings per clean change justifies.

## Action Items

1. [ ] The verifier task in review-agents, with experiment entry 002 reporting recall at each point.
