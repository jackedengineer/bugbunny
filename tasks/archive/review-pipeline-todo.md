# Tasks: review-pipeline V1

Plan: `tasks/plan.md` · Spec: `spec/SPEC-review-pipeline.md` · "SC n" refers to the spec's numbered success criteria.

**Every task** is done test-first and ends with all three of these passing, in addition to its own verification:

```bash
pnpm lint
```

```bash
pnpm typecheck
```

```bash
pnpm test
```

Paths are under `packages/pipeline/src/` unless they start with `packages/` or are root files.

---

## Phase 1: Foundation and walking skeleton

## Task 1: Tooling for direct TypeScript execution and coverage

**Description:** Configure the workspace so Node runs `.ts` files directly and coverage can be measured. Switch the shared package's imports to carry the `.ts` extension.

**Acceptance criteria:**

- [x] `tsconfig.base.json` enables `allowImportingTsExtensions` and `erasableSyntaxOnly`, with Node types available
- [x] `@types/node` and `@vitest/coverage-v8` are added as dev dependencies; a root `vitest.config.ts` defines coverage
- [x] `path.matchesGlob` and `util.parseArgs` work on the pinned Node version without a warning that blocks use

**Verification:**

- [x] Manual check: `node packages/shared/src/index.ts` exits 0
- [x] Manual check: `pnpm vitest run --coverage packages/shared` prints a coverage table

**Dependencies:** None

**Files likely touched:** `tsconfig.base.json`, `package.json`, `pnpm-lock.yaml`, `vitest.config.ts`, `packages/shared/src/index.ts`

**Estimated scope:** Small

## Task 2: Shared contracts

**Description:** Define the data contracts the spec lists under "Interfaces at the boundary" as zod schemas with inferred types: `Candidate`, the extended `Finding`, the run types and the trace envelope.

**Acceptance criteria:**

- [x] `Candidate` and `Finding` schemas exist; `Finding` gains a `category` and the `deterministic-check` verification value; the existing blocker rule still holds
- [x] `ReviewInput`, `RunResult`, `RunReport`, `UsageRecord`, `GateConfig` and `GateStep` schemas exist, with gate defaults of 0.7 and 5
- [x] A trace event envelope and the pipeline's own event types exist as one discriminated union

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/shared`

**Dependencies:** Task 1

**Files likely touched:** `packages/shared/src/finding.ts`, `packages/shared/src/run.ts`, `packages/shared/src/trace.ts`, `packages/shared/src/index.ts`, plus tests

**Estimated scope:** Medium

## Task 3: Fixture-repository builder

**Description:** Create the `packages/pipeline` package and a test helper that builds a real git repository in a temporary directory from a short description of commits. Every later test uses it.

**Acceptance criteria:**

- [x] The helper creates a repository with the described commits and returns their SHAs
- [x] Output is deterministic: fixed author, dates and default branch, with user and system git configuration ignored
- [x] It supports the cases later tasks need: renames, deletions, binary files, symlinks, file modes

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/testing`

**Dependencies:** Task 1

**Files likely touched:** `packages/pipeline/package.json`, `packages/pipeline/tsconfig.json`, `testing/fixture-repo.ts`, `testing/fixture-repo.test.ts`

**Estimated scope:** Medium

## Task 4: Safe git invocation and ref resolution

**Description:** Write the single helper through which the module calls git, and the function that turns a user-supplied ref into a commit SHA. This is the module's main contact with untrusted input.

**Acceptance criteria:**

- [x] Git is called only with `execFile`, fixed arguments, a timeout, an output cap, and an environment that ignores system and user configuration
- [x] A ref that does not resolve to a commit, or begins with a dash, is rejected before any other git command runs (SC 5)
- [x] In a fixture repository configured with an external diff driver and a textconv filter that write a marker file, no marker file appears (SC 11)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/git`
- [x] Manual check: search the package for other process-spawning calls; there are none

**Dependencies:** Task 3

**Files likely touched:** `git/exec.ts`, `git/refs.ts`, `git/exec.test.ts`, `git/refs.test.ts`

**Estimated scope:** Small

## Task 5: Walking skeleton: `review()` and the trace writer

**Description:** Make `review()` run end to end with nothing in the middle: resolve the refs, open a trace, return an empty result. Define the stage interfaces file. Later tasks fill in the stages.

**Acceptance criteria:**

- [x] `review(input)` on a fixture repository returns a `RunResult` that validates against its schema, with status `complete` and no findings
- [x] The trace writer emits JSON lines with a run id, sequence number and timestamp; run start and finish events validate (SC 32, 33 in part)
- [x] Clock and id generator are injected through an internal factory; the public signature matches the spec

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/review.test.ts packages/pipeline/src/trace`

**Dependencies:** Tasks 2, 4

**Files likely touched:** `review.ts`, `stages.ts`, `trace/writer.ts`, `review.test.ts`, `trace/writer.test.ts`

**Estimated scope:** Medium

## Checkpoint A: skeleton runs end to end (owner review)

- [x] All tests pass
- [x] `review()` returns a valid empty result and a valid trace for a fixture repository
- [x] **Owner reviews the contracts in `packages/shared`** before Phase 2 (approved 2026-11-24)
- [x] Backup archive sent, or commits pushed if a repository exists

---

## Phase 2: What changed and what can be read

## Task 6: Diff intake: the change set

**Description:** Compute the change set between the merge base and the head: files with status, renames, hunks and head-side line numbers. The file list comes from `git diff --raw -z`; hunks come from one diff per file.

**Acceptance criteria:**

- [x] Added, modified, deleted and renamed files are reported with correct status and old path (SC 1)
- [x] Hunks carry correct head-side line numbers and the text of added lines, including files with no trailing newline
- [x] Paths with spaces, quotes and non-ASCII characters, mode-only changes and binary files are handled without a parse error

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/diff`

**Dependencies:** Task 5

**Files likely touched:** `diff/change-set.ts`, `diff/compute.ts`, `diff/parse-hunks.ts`, plus tests

**Estimated scope:** Medium

## Task 7: Exclusions and risk tags

**Description:** Mark files that should not be reviewed and tag the rest by risk, using path rules and generated-file markers.

**Acceptance criteria:**

- [x] Lockfiles, vendored and build directories, minified, binary and generated files are excluded, each with a reason (SC 2)
- [x] Reviewable files carry risk tags for authentication, authorisation, payments, migrations, configuration and API routes (SC 3)
- [x] Rules are a data table, so adding one needs no code change elsewhere

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/diff`

**Dependencies:** Task 6

**Files likely touched:** `diff/exclusions.ts`, `diff/risk.ts`, plus tests

**Estimated scope:** Small

## Task 8: Size limit and risk ordering

**Description:** When a change is larger than the limit, keep the highest-risk files and record the rest as not reviewed.

**Acceptance criteria:**

- [x] Over 150 files or 4,000 changed lines, files are kept in risk order up to the limit (SC 4)
- [x] Files left out are listed in the change set and the run is marked `partial`
- [x] Both limits are configurable through `ReviewInput`

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/diff`

**Dependencies:** Task 7

**Files likely touched:** `diff/limit.ts`, `diff/limit.test.ts`, `diff/compute.ts`

**Estimated scope:** Small

## Task 9: Runtime: path validation and file reads

**Description:** Define the `Runtime` interface and implement path validation and `readFile` on `GitRuntime`, reading from git objects at the pinned commit.

**Acceptance criteria:**

- [x] Content is returned exactly as committed, for the head or the base, with optional line ranges, regardless of working tree state (SC 6)
- [x] Absolute paths, `..`, NUL bytes and leading dashes are refused; a symlink returns its link text flagged; a submodule is reported unreadable (SC 7, 8)
- [x] Files over 256 KB are cut at a line boundary and flagged; binary files are flagged and return no content (SC 9 in part)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/runtime`

**Dependencies:** Task 4

**Files likely touched:** `runtime/types.ts`, `runtime/path.ts`, `runtime/git-runtime.ts`, plus tests

**Estimated scope:** Medium

## Task 10: Runtime: list, glob and grep

**Description:** Implement the remaining three `Runtime` methods against the pinned commit.

**Acceptance criteria:**

- [x] `listDir` returns entries with their type; `glob` matches tracked paths; `grep` returns path, line and text
- [x] Results over their limits are cut and flagged (SC 9)
- [x] A search pattern cannot be read as a git option, and a slow pattern is stopped by the timeout
- [x] The runtime exposes exactly four methods, and a test fails if a fifth is added (SC 10; moved here from Task 9, since the object is only complete now)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/runtime`

**Dependencies:** Task 9

**Files likely touched:** `runtime/git-runtime.ts`, `runtime/git-runtime.test.ts`

**Estimated scope:** Medium

## Checkpoint B: real change sets and safe reads

- [x] All tests pass
- [x] `review()` reports a correct change set for two commits of this repository
- [x] Diff time for a 150-file change and median read time are measured and written into ADR-0005
- [x] Backup archive sent, or commits pushed

---

## Phase 3: Noise gate

## Task 11: Candidate validation and location check

**Description:** The first gate step. Parse untrusted candidates and drop any whose cited location does not exist at the head commit.

**Acceptance criteria:**

- [x] A candidate that fails the schema is dropped and counted; the rest continue (SC 14)
- [x] A candidate citing a missing file, or a line past the end of the file, is dropped with the reason (SC 21)
- [x] The shared step signature and the dropped-item record are defined for the steps that follow

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/gate`

**Dependencies:** Tasks 2, 9

**Files likely touched:** `gate/types.ts`, `gate/validate.ts`, `gate/location.ts`, plus tests

**Estimated scope:** Medium

## Task 11b: Pre-existing check

**Description:** Hold back findings on code the change did not touch, unless the finding names the changed line that causes it. Added on 2026-12-07 with the owner's approval. Extends the shared contracts: a `pre-existing` gate step, a `holdBackPreExisting` setting and an optional `causedBy` location.

**Acceptance criteria:**

- [x] A candidate more than three lines from every touched line, with no `causedBy`, is held back with a reason; one within three lines is kept (SC 40)
- [x] A candidate with a `causedBy` on a touched line is kept and its finding carries the cause; a `causedBy` on an untouched line does not rescue it (SC 41)
- [x] With `holdBackPreExisting` off, the step keeps everything; lines next to a pure removal count as touched

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/gate packages/shared`

**Dependencies:** Tasks 6, 11

**Files likely touched:** `packages/shared/src/finding.ts`, `packages/shared/src/run.ts`, `gate/pre-existing.ts`, plus tests

**Estimated scope:** Medium

## Task 12: Fingerprint and merge

**Description:** Compute a stable fingerprint for each candidate and merge duplicates.

**Acceptance criteria:**

- [x] The fingerprint is built from category, path and the whitespace-normalised cited text, and does not change when line numbers shift
- [x] Candidates with the same fingerprint, or the same category and overlapping lines in one file, merge into one (SC 24)
- [x] The merged finding keeps the higher severity and confidence and records every source

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/gate`

**Dependencies:** Task 11

**Files likely touched:** `gate/fingerprint.ts`, `gate/merge.ts`, plus tests

**Estimated scope:** Small

## Task 13: Verifier outcome, verification policy and confidence floor

**Description:** Three small steps that decide what survives on the strength of its checking.

**Acceptance criteria:**

- [x] A refuted candidate is always dropped (SC 22)
- [x] With the default policy, a finder candidate with no confirming verdict is held back; deterministic-check findings are exempt (SC 23)
- [x] Findings below the confidence floor are dropped; deterministic-check findings are exempt

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/gate`

**Dependencies:** Task 11

**Files likely touched:** `gate/verification.ts`, `gate/threshold.ts`, plus tests

**Estimated scope:** Small

## Task 14: Suppression, cap and gate composition

**Description:** Add the last two steps and compose all seven into the gate, in the fixed order. The first three (validation aside: location and pre-existing) form an intake half that runs before the verifier; the rest run after it.

**Acceptance criteria:**

- [x] A finding matching the JSON suppression store is dropped unless its category is in the critical list (SC 25)
- [x] At most `maxFindings` are returned, ordered by severity then confidence; `heldBack` counts the rest by step (SC 26)
- [x] The gate applies the seven steps in the spec's order, and a test fails if the order changes (SC 20)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/gate`

**Dependencies:** Tasks 12, 13

**Files likely touched:** `gate/suppression.ts`, `gate/cap.ts`, `gate/run-gate.ts`, plus tests

**Estimated scope:** Medium

## Checkpoint C: the gate decides and explains

- [x] All tests pass
- [x] For a mixed batch of candidates, every dropped item carries its step and a reason, and the counts add up
- [x] Backup archive sent, or commits pushed

---

## Phase 4: Stages

## Task 15: Triage rules and the skip path

**Description:** Add the default rule-based triage and make `review()` stop early when there is nothing to review.

**Acceptance criteria:**

- [x] A change with only documentation or excluded files ends as `skipped`, and no check, finder or verifier is called (SC 12)
- [x] A change touching a high-risk path gets depth `deep`; other reviewable changes get `standard` (SC 13)
- [x] The triage decision and its reason are written to the trace

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/triage packages/pipeline/src/review.test.ts`

**Dependencies:** Tasks 7, 5

**Files likely touched:** `triage/rules.ts`, `triage/rules.test.ts`, `review.ts`, `review.test.ts`

**Estimated scope:** Small

## Task 16: Running checks and finders with isolation

**Description:** Run checks, then finders in parallel, so that one failing stage cannot take down the run. Add stub stages for tests and for other modules.

**Acceptance criteria:**

- [x] Checks run before finders; finders run in parallel and receive the stage context
- [x] A finder that throws or passes its deadline is recorded in the trace and the run is marked `partial` (SC 15)
- [x] When the abort signal fires, no new stage starts and the run returns what it has as `partial` (SC 16)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/run-stages.test.ts`

**Dependencies:** Tasks 5, 10

**Files likely touched:** `run-stages.ts`, `run-stages.test.ts`, `testing/stub-stages.ts`, `review.ts`

**Estimated scope:** Medium

## Task 17: Verifier wiring, snapshots and usage

**Description:** Pass candidates to the verifier, run the gate, and record what the evals need to see.

**Acceptance criteria:**

- [x] Verifier verdicts reach the gate; a verifier that fails leaves candidates unverified and the run `partial`
- [x] `RunResult.snapshots` holds candidates, candidates after the verifier, and findings after the gate
- [x] Usage records returned by stages are summed into the run report by tier
- [x] Validation, location and pre-existing checks run before the verifier is called, so it never sees a candidate that will be dropped (SC 43)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/review.test.ts`

**Dependencies:** Tasks 14, 16

**Files likely touched:** `review.ts`, `run-stages.ts`, `review.test.ts`

**Estimated scope:** Small

## Task 18: Secret scan

**Description:** The first deterministic check: high-precision patterns over added lines.

**Acceptance criteria:**

- [x] Each format in SC 17 is detected on an added line and reported with `deterministic-check` verification
- [x] The same string on a removed or unchanged line, and documented placeholder forms, are not reported (SC 18)
- [x] No finding contains a full secret: text shows a prefix and a mask (SC 19)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/checks`
- [x] Manual check: no complete key-shaped string appears in any committed file

**Dependencies:** Tasks 6, 16

**Files likely touched:** `checks/secret-scan.ts`, `checks/patterns.ts`, plus tests

**Estimated scope:** Medium

## Checkpoint D: stub agents end to end

- [x] All tests pass
- [x] With stub stages: more than five candidates yield five findings; a refuted candidate is absent; a throwing finder yields `partial`
- [x] A fixture change that adds a key-shaped string yields one masked finding with default stages
- [x] Backup archive sent, or commits pushed

---

## Phase 5: Output and command line

## Task 19: Sanitiser

**Description:** Make any text that came from a model or a repository safe to post in a pull request.

**Acceptance criteria:**

- [x] User mentions are neutralised; raw HTML and images are removed; links to hosts off the allowlist become plain text (SC 30)
- [x] Code fences are balanced, and control characters are removed
- [x] Text over its limit is cut and marked as cut (SC 31)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/render`

**Dependencies:** Task 2

**Files likely touched:** `render/sanitise.ts`, `render/sanitise.test.ts`

**Estimated scope:** Small

## Task 20: Verdict renderer

**Description:** Render one Markdown verdict from a run.

**Acceptance criteria:**

- [x] The verdict has a summary line, each finding with location, explanation and evidence, and the held-back count (SC 28)
- [x] A complete run with no findings renders "All clear"; a partial or failed run renders "Review incomplete" with the reason and never "All clear" (SC 29)
- [x] The whole verdict stays under 20,000 characters (SC 31)
- [x] The verdict ends with one machine-readable `bugbunny-result` line that parses against its schema (SC 42)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/render`
- [x] Manual check: read the snapshot files; they look right as a pull request comment

**Dependencies:** Task 19

**Files likely touched:** `render/verdict.ts`, `render/verdict.test.ts`, snapshot files

**Estimated scope:** Small

## Task 21: Output files and run report

**Description:** Write the four output files and complete the run report.

**Acceptance criteria:**

- [x] With `outDir` set, `findings.json`, `verdict.md`, `report.json` and `trace.jsonl` are written, and each validates against its schema (SC 32)
- [x] The report lists stage timings, exclusions with reasons, files not reviewed and summed usage
- [x] The trace has an event for each check finding, candidate, verifier verdict, gate decision and error (SC 33)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/output packages/pipeline/src/review.test.ts`

**Dependencies:** Tasks 17, 20

**Files likely touched:** `output/write.ts`, `output/write.test.ts`, `review.ts`

**Estimated scope:** Small

## Task 22: Command line

**Description:** The `review` command.

**Acceptance criteria:**

- [x] `review --repo <path> --base <ref> --head <ref>` prints the verdict and writes the output files (SC 35)
- [x] Exit codes: 0 for nothing at or above `--fail-on`, 1 for at least one, 2 for a usage error or failed run (SC 36)
- [x] `--json` prints only the `RunResult` on standard output (SC 37)

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/cli.test.ts`
- [x] Manual check: `node packages/pipeline/src/cli.ts review --repo . --base HEAD~1 --head HEAD` prints a verdict

**Dependencies:** Task 21

**Files likely touched:** `cli.ts`, `cli.test.ts`, `packages/pipeline/package.json`

**Estimated scope:** Small

## Checkpoint E: usable from a terminal

- [x] All tests pass
- [x] The command prints a verdict for a real change in this repository and writes four valid files
- [x] Backup archive sent, or commits pushed

---

## Phase 6: Hardening and close-out

## Task 23: Coverage floor in CI and the trace-explains-why test

**Description:** Enforce the coverage floor and prove the trace is sufficient to explain a decision.

**Acceptance criteria:**

- [x] CI fails if line coverage in `gate/`, `runtime/`, `diff/` or `render/` drops below 90% (SC 38)
- [x] An integration test answers, from the trace file alone, why one candidate was posted and why another was dropped (SC 34)
- [x] Every success criterion in the spec is mapped to a named test in a short table in the package README

**Verification:**

- [x] Tests pass: `pnpm vitest run --coverage packages/pipeline`
- [x] Manual check: lower a threshold locally and confirm the command fails

**Dependencies:** Task 22

**Files likely touched:** `vitest.config.ts`, `.github/workflows/ci.yml`, `trace/explain.test.ts`, `packages/pipeline/README.md`

**Estimated scope:** Small

## Task 24: Performance benchmark and runs on real repositories

**Description:** Measure the pipeline's own overhead and run it on real code, as the charter requires.

**Acceptance criteria:**

- [x] A benchmark test processes a 150-file change with stub stages in under 5 seconds, or the target is revised with the measured figure and a reason (SC 39)
- [x] The command is run on real changes in this repository and two public repositories; results and any defects found are written to an experiment entry
- [x] Defects found are fixed or listed as follow-up tasks

**Verification:**

- [x] Tests pass: `pnpm vitest run packages/pipeline/src/bench.test.ts`
- [x] Manual check: the experiment entry exists with the three runs

**Dependencies:** Task 23

**Files likely touched:** `bench.test.ts`, `docs/experiments/001-pipeline-on-real-repos.md`

**Estimated scope:** Small

## Task 25: Close-out

**Description:** Bring the documents in line with what was built.

**Acceptance criteria:**

- [x] The spec is updated for anything that changed during the build
- [x] The root README status and layout are current
- [x] Draft material that this module absorbed is removed from `docs/drafts/`

**Verification:**

- [x] Manual check: every link in the README and the spec resolves

**Dependencies:** Task 24

**Files likely touched:** `spec/SPEC-review-pipeline.md`, `README.md`, `docs/drafts/reviewer-core/*`

**Estimated scope:** Small

## Checkpoint: Complete (owner review)

- [x] All 43 success criteria pass (39 in the approved spec, 4 added on 2026-12-07)
- [x] Lint, typecheck, tests and the coverage floor pass in CI (run 48032429464 on `fadec23`)
- [x] **Owner reviews the module** before the next module spec is written (approved 2026-12-08)
