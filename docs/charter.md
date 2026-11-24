# Charter

## Purpose

Build a working, measured agent system that reviews pull requests and tests the running app, and can show its numbers.
The product target is solo developers and teams under ten. The engineering target is a system whose quality, cost and safety are demonstrated, not claimed.

The product blueprint (positioning, pricing, full architecture) is the reference for what the finished product is. This charter governs how it gets built.

## The six rules

Every change is held to these. They are ordered by weight.

| #   | Rule                                           | What it means in practice                                                                                                                                       |
| --- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Eval numbers for everything the agent does** | No agent behaviour ships without an eval case. A change to a prompt, a model, a tool or agent logic reports the eval delta: before, after, and cost.            |
| 2   | **Failures are written down**                  | Every experiment gets an entry in `docs/experiments/`, including the ones that made things worse. Negative results are kept.                                    |
| 3   | **Cost and latency are measured**              | Every run emits tokens by model tier, cache-read share, dollars and wall time. Budgets are enforced in code. No cost figure is quoted unless a run produced it. |
| 4   | **It runs on real code**                       | Each milestone ends with the system running against real repositories, not only fixtures.                                                                       |
| 5   | **Security is demonstrated**                   | The prompt-injection suite and the isolation tests run in CI. A claimed boundary has a test that tries to cross it.                                             |
| 6   | **Every decision can be defended**             | A choice between real alternatives gets an ADR with the options that lost and what evidence would reopen it.                                                    |

## Scope

**In scope now (milestones 1 to 4):** the reviewer, the QA agent, and the loop between them, on one stack: GitHub, TypeScript web apps, preview deployments.

**Deferred:** the Expo web and mobile app, billing, the open GitHub Action runner, a second git host. They are in the blueprint and stay out of the build until milestone 4 passes its gate.

## Milestones and gates

| #   | Milestone                                                                                           | Needs                                               | Gate to move on                                                                                                                                                           |
| --- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Reviewer core and eval harness.** The agent runs from a CLI on a local checkout.                  | A model API key. No other accounts.                 | Eval report v1 committed: recall, silence, injection, cost and latency over at least 30 + 30 + 15 cases. At least five experiment entries, one of them a negative result. |
| 2   | **Hosted reviewer on real pull requests.** GitHub App, API, verdict workflow, sandbox, model proxy. | GitHub App, Cloudflare, Inngest, Neon, E2B accounts | One verdict comment posted on real pull requests in at least three repositories. Isolation tests pass. Measured cost per push.                                            |
| 3   | **Preview QA.** Plain-English flows, cached replay, video and trace, failure triage.                | A preview host                                      | Under 5% of red runs later classed as flake or drift. Warm run of five flows under two minutes.                                                                           |
| 4   | **The loop and the ship-safe pack.** Diff-aware flow selection, runtime probes.                     | —                                                   | Evidence-backed findings are acted on measurably more often than the rest.                                                                                                |

Milestone 1 comes first because it produces the numbers the other rules depend on and needs no infrastructure. See ADR-0001.

## Definition of done for any change

- It traces to a task, and the task to a requirement.
- Lint, typecheck and tests pass.
- If it touches agent behaviour: an eval delta and an experiment entry.
- If it adds a boundary or a guard: a test that tries to break it.
- If it made a choice between alternatives: an ADR.
- Docs and specs changed in the same pull request.
