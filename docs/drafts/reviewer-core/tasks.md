# 001 Reviewer core and eval harness: tasks

**Status:** draft for review. Tasks run in order unless marked parallel. Each task ends with lint, typecheck and tests passing.

The order is deliberate: the eval harness and its first cases are built before the finders, so the first finder is measured from its first run.

## Foundation

- [x] **T0 Repository scaffold.** Workspace, TypeScript, lint, tests, CI, shared `Finding` contract with tests.
- [ ] **T1 Package skeletons.** `packages/agent` and `packages/evals` with build config and an empty `review()` that returns a valid empty result. _Verify:_ typecheck passes; a test calls `review()`.

## Deterministic core (no model calls)

- [ ] **T2 Runtime and path guard.** `Runtime` interface and `LocalRuntime`. _Satisfies:_ R9.1, R9.2. _Verify:_ tests for `..`, absolute paths, symlinks out of the root; a test asserts the interface has no write or exec method.
- [ ] **T3 Diff intake.** Ref pair to changed files, hunks and exclusions; size limit and ordering. _Satisfies:_ R1. _Verify:_ tests on a fixture repository with renames, binary files, lockfiles and an oversized diff.
- [ ] **T4 Trace writer.** JSONL events with a typed schema. _Satisfies:_ R11. _Verify:_ tests; a trace round-trips through its schema.
- [ ] **T5 Noise gate.** Fingerprint, merge, threshold, cap, suppression store interface with a JSON file backing, location check. _Satisfies:_ R6. _Verify:_ one test per gate step, plus ordering.
- [ ] **T6 Renderer and sanitiser.** _Satisfies:_ R7.1, R7.2, R9.5. _Verify:_ snapshot tests; tests that mentions, HTML and unknown links are removed.
- [ ] **T7 Secret scan check.** `Check` interface and the first check. _Satisfies:_ R3. _Verify:_ tests with planted keys and near-misses.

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

- [ ] **T15 Triage.** _Satisfies:_ R2. _Verify:_ tests on path rules; eval that `skip` makes no finder calls.
- [ ] **T16 First finder (correctness) and the pipeline.** _Satisfies:_ R4.1, R4.3. _Verify:_ **baseline eval report v0** on the first cases. Experiment entry 001.
- [ ] **T17 Verifier.** _Satisfies:_ R5. _Verify:_ eval delta against v0: recall at each point and findings per clean change. Experiment entry 002.
- [ ] **T18 Remaining finders.** Access control, data and migrations, error handling. _Verify:_ one eval delta and one experiment entry per finder.
- [ ] **T19 Prompt-injection hardening.** _Satisfies:_ R9.3, R9.4. _Verify:_ injection set at 100%, or an experiment entry explaining what still gets through.

## CLI and gate

- [ ] **T20 CLI.** `review`, `eval run`, `eval compare`. _Satisfies:_ R12.
- [ ] **T21 Full case sets.** Grow to 30 recall, 30 silence, 15 injection.
- [ ] **T22 Cascade against single model.** Run both configurations on the full sets. ADR for the result. Experiment entry.
- [ ] **T23 Eval report v1 and milestone review.** Publish the report, check the charter's milestone 1 gate, list what moves to milestone 2.
