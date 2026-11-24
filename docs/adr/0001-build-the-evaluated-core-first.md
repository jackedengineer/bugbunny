# ADR-0001: Build the evaluated reviewer core before any hosted infrastructure

**Status:** Accepted (owner approved the capability map and its build order, 2026-11-24)
**Date:** 2026-11-24
**Deciders:** Project owner

## Context

The blueprint's first stage was a hosted reviewer: GitHub App, API, verdict workflow, sandbox and agent together. The charter's highest-weight rule is eval numbers for everything the agent does. The hosted pieces need five external accounts and produce no quality numbers by themselves.

## Decision

Milestone 1 is the agent and its eval harness, run from a CLI on a local checkout. The hosted plumbing becomes milestone 2 and wraps an agent that is already measured.

## Options Considered

### Option A: Hosted reviewer first (the blueprint's order)

| Dimension        | Assessment                                 |
| ---------------- | ------------------------------------------ |
| Complexity       | High: six systems before the first finding |
| Cost             | Free tiers, but five accounts to set up    |
| Scalability      | Not relevant yet                           |
| Team familiarity | Mixed                                      |

**Pros:** A real pull request comment early. Infrastructure risks surface early.
**Cons:** No numbers until late. Agent bugs and plumbing bugs are tangled. Slow iteration on prompts.

### Option B: Evaluated core first

| Dimension        | Assessment                     |
| ---------------- | ------------------------------ |
| Complexity       | Low: two packages, one API key |
| Cost             | Model tokens for evals only    |
| Scalability      | Not relevant yet               |
| Team familiarity | High                           |

**Pros:** Numbers from the first finder. Fast loop on agent quality. The core is reused unchanged behind a runtime adapter.
**Cons:** Nothing visible on GitHub for a while. Infrastructure unknowns are deferred.

## Trade-off Analysis

The agent's quality is the product and the hardest part; the plumbing is known work. Option B gets evidence on the hard part first and makes every later change measurable. The deferred risks are listed in the blueprint as first-week checks for milestone 2 and are cheap to spike.

## Consequences

- Easier: prompt and model iteration, cost measurement, a publishable eval report early.
- Harder: showing a live demo before milestone 2.
- Revisit if: an infrastructure unknown (the SDK inside a Worker, the proxy's CPU limit) looks likely to force a design change. Spike it early.

## Action Items

1. [x] Owner confirms the order.
2. [ ] The hosted-reviewer spec is written when milestone 1 reaches its first eval report.
