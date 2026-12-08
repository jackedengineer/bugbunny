# 001 Reviewer core and eval harness: tasks

**Status:** draft for review. Tasks run in order unless marked parallel. Each task ends with lint, typecheck and tests passing.

> **2026-12-08.** Everything `review-pipeline` built has been removed from this draft: it now lives in [`spec/SPEC-review-pipeline.md`](../../../spec/SPEC-review-pipeline.md) and in the code. What is left is unbuilt and feeds the specs of `model-layer`, `eval-harness` and `review-agents`.

Removed as built: T0 to T7, T15 (rule-based triage) and the `review` command from T20.

The order is deliberate: the eval harness and its first cases are built before the finders, so the first finder is measured from its first run.

## Model layer

- [ ] **T8 ModelClient, pricing, budget, ledger.** Interface, `FakeModelClient`, cost ledger, `Budget`. _Satisfies:_ R8.1, R8.4, R7.3. _Verify:_ tests for charging, the cap, and the run report totals.
- [ ] **T9 Anthropic client.** Official SDK, prompt caching, schema-constrained output, refusal handling. _Satisfies:_ R8.2, R8.3, R8.5. _Verify:_ integration tests against recorded responses; one live smoke call run by hand.
- [ ] **T10 Agent loop.** Tool loop with limits and hooks. _Satisfies:_ R4.2, R4.4. _Verify:_ tests with the fake client for each limit and for a tool error.

## Eval harness (before the agents it measures)

- [ ] **T11 Case format, loader and repository cache.** _Satisfies:_ R10.1 to R10.3 (format). _Verify:_ tests; a case with a bad patch fails loudly.
- [ ] **T12 Graders and report.** Location-overlap grader, silence counter, injection grader, three-point recall, cost and latency, spread, thresholds. _Satisfies:_ R10.4 to R10.8. _Verify:_ tests on hand-made results, including edge cases at the three-line boundary.
- [ ] **T13 Compare command.** _Satisfies:_ R10.6, R12.3. _Verify:_ test on two fixture reports.
- [ ] **T14 First cases.** 10 recall, 10 silence, 5 injection, each read by a person. _Verify:_ the harness loads and applies every case.

## Agents

- [ ] **T16 First finder (correctness) and the pipeline.** _Satisfies:_ R4.1, R4.3. _Verify:_ **baseline eval report v0** on the first cases. Experiment entry 001.
- [ ] **T17 Verifier.** _Satisfies:_ R5. _Verify:_ eval delta against v0: recall at each point and findings per clean change. Experiment entry 002.
- [ ] **T18 Remaining finders.** Access control, data and migrations, error handling. _Verify:_ one eval delta and one experiment entry per finder.
- [ ] **T19 Prompt-injection hardening.** _Satisfies:_ R9.3, R9.4. _Verify:_ injection set at 100%, or an experiment entry explaining what still gets through.

## CLI and gate

- [ ] **T20 CLI.** `eval run`, `eval compare`. _Satisfies:_ R12.2, R12.3.
- [ ] **T21 Full case sets.** Grow to 30 recall, 30 silence, 15 injection.
- [ ] **T22 Cascade against single model.** Run both configurations on the full sets. ADR for the result. Experiment entry.
- [ ] **T23 Eval report v1 and milestone review.** Publish the report, check the charter's milestone 1 gate, list what moves to milestone 2.
