# ADR-0004: Give agents search tools instead of a code index

**Status:** Accepted (from the blueprint; revisit on large repositories)
**Date:** 2026-11-24
**Deciders:** Project owner

## Context

A reviewer needs code beyond the diff: callers, types, related handlers. The two ways to supply it are a prebuilt index (embeddings, sometimes a call graph) queried before the model runs, or tools the agent uses to look things up as it reasons. Target repositories are small to medium TypeScript web apps.

## Decision

Agents get four read-only tools over the checkout: read, list, glob and grep. No embedding index or vector database for code in milestones 1 to 4.

## Options Considered

### Option A: Embedding index plus retrieval

| Dimension        | Assessment                                                    |
| ---------------- | ------------------------------------------------------------- |
| Complexity       | High: chunking, embedding, storage, re-indexing on every push |
| Cost             | Index build and storage per repository                        |
| Scalability      | Good on very large repositories                               |
| Team familiarity | Medium                                                        |

**Pros:** Finds semantically related code that grep misses. Fast lookups on huge codebases.
**Cons:** A pipeline to build and keep fresh. Retrieval quality is a second thing to evaluate. Stores customer code, which the security model avoids.

### Option B: Agentic search with tools

| Dimension        | Assessment                                   |
| ---------------- | -------------------------------------------- |
| Complexity       | Low: four tools                              |
| Cost             | More tokens per review on large repositories |
| Scalability      | Weakens as repositories grow                 |
| Team familiarity | High                                         |

**Pros:** Nothing to build or keep in sync. Always reads the exact head commit. No customer code stored. One vendor reported its resolution rate rising from 52% to over 70% after moving to a fully agentic design.
**Cons:** Spends turns on exploration. Can miss code that shares no keyword with the change.

## Trade-off Analysis

For small repositories the index solves a problem that grep already solves, and adds a storage and freshness burden. The token cost of exploration is bounded by per-agent budgets and is measured in every run report.

## Consequences

- Easier: milestone 1 has no storage; the security model stays simple.
- Harder: recall on changes whose impact is far from the diff.
- Revisit if: eval cases fail because the relevant code was never opened, or target repositories pass roughly 500k lines. A cached repo brief is the first step before any index.

## Action Items

1. [ ] The runtime and agent-loop tasks, once written.
2. [ ] Tag eval failures with "relevant code never opened" so this decision has data.
