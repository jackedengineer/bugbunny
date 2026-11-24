# ADR-0002: Own the agent loop on the Messages API

**Status:** Accepted (from the stack discussion; reopen if the owner disagrees)
**Date:** 2026-11-24
**Deciders:** Project owner

## Context

The reviewer and QA agents are multi-turn tool-using loops. Three ways exist to run one: a hosted agent service, a packaged agent SDK, or a loop written here on the plain Messages API. The product needs customers' own model keys routed through a proxy, a second model family for the verifier, its own sandbox image with a browser, and per-turn budget and trace data for evals.

## Decision

Write the loop in `packages/agent` on the Messages API, behind the `ModelClient` interface.

## Options Considered

### Option A: Hosted agent service (the provider runs the loop and a sandbox)

| Dimension        | Assessment                              |
| ---------------- | --------------------------------------- |
| Complexity       | Low: no harness to host                 |
| Cost             | Session runtime billed on top of tokens |
| Scalability      | Provider's problem                      |
| Team familiarity | Low                                     |

**Pros:** Least code. Managed sandbox, state and scheduling.
**Cons:** One provider. Their sandbox, not a custom image with Playwright. Less control over per-turn budget and trace. Customer keys through our proxy do not fit.

### Option B: Packaged agent SDK run on our own compute

| Dimension        | Assessment    |
| ---------------- | ------------- |
| Complexity       | Low to medium |
| Cost             | Tokens only   |
| Scalability      | Ours          |
| Team familiarity | Medium        |

**Pros:** Built-in file tools, context management, subagents.
**Cons:** One provider. Built-in tools include write and shell, which this design forbids. Harder to make the tool surface read-only by construction.

### Option C: Own loop on the Messages API

| Dimension        | Assessment                                      |
| ---------------- | ----------------------------------------------- |
| Complexity       | Medium: loop, limits, retries, context are ours |
| Cost             | Tokens only                                     |
| Scalability      | Ours                                            |
| Team familiarity | High                                            |

**Pros:** Any provider behind one interface. Tool surface is exactly four read-only tools. Full budget and trace hooks. Same loop runs locally, in CI and in a sandbox.
**Cons:** More code to own and test. No free context management.

## Trade-off Analysis

The constraints that decide it are the read-only tool surface, per-turn measurement and provider independence. Options A and B save code now but take those away. A review run is short, so the context-management features they offer matter little here.

## Consequences

- Easier: evals, cost accounting, a second provider, security review of the tool surface.
- Harder: the loop's edge cases (refusals, truncated tool input, retries) are ours to handle and test.
- Revisit if: harness maintenance starts to dominate agent work, or QA flows need long sessions that outgrow a simple loop.

## Action Items

1. [ ] the model-layer and review-agents task lists, once written.
2. [ ] Decide between the SDK's tool-runner helper and a hand-written loop when implementing T10.
