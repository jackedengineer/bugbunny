# Implementation Plan: review-pipeline V1

Source spec: `spec/SPEC-review-pipeline.md` (approved 2026-11-24)

Task details, acceptance criteria and verification steps are in `tasks/todo.md`.

## Overview

Build the model-free frame of a code review in `packages/pipeline`, with its data contracts in `packages/shared`. The work starts with a walking skeleton, a `review()` call that runs end to end and returns an empty verdict, and then adds one capability at a time, each visible through `review()`: what changed, what agents may read, what gets filtered, what gets shown. The parts that touch untrusted input (git invocation, path handling) come first, because they carry the most risk and the most unknowns.

## Dependency graph

```
contracts (shared)
   │
   ├── safe git invocation
   │      ├── diff intake ── exclusions, risk tags ── size limit
   │      └── git runtime (read, list, glob, grep)
   │
   ├── trace writer
   ├── gate steps ── need the runtime only for the location check
   ├── secret scan ── needs the change set
   ├── triage rules ── need risk tags
   ├── sanitiser ── verdict renderer
   │
   └── review() ── wires all of the above ── output files ── command line
```

## Architecture Decisions

- **Read from git objects at a pinned commit.** Exact, repeatable, and symlinks cannot be followed. ADR-0005.
- **One safe way to call git.** A single helper uses `execFile` with fixed arguments, a timeout, an output cap, and an environment that ignores system and user git configuration. Nothing else in the module spawns a process.
- **File list from `git diff --raw -z`, hunks from one diff per reviewable file.** The raw list handles odd paths safely, and excluded files cost nothing. Up to 150 git calls per review; measured at checkpoint B, with a single-patch parser as the fallback.
- **The gate is a list of pure steps.** Each step takes findings and returns what it kept and what it dropped with a reason. The order is data, and a test asserts it.
- **Stage output is untrusted.** Finder results arrive as `unknown[]` and are parsed against the `Candidate` schema before anything else sees them.
- **Clock and id generator are injected** through an internal factory, so the public `review(input, stages)` signature stays as the spec defines it.
- **Tests use real git.** Fixture repositories are built at test time by a helper. Git is never mocked, because the bugs worth catching are in how git behaves.
- **Secret patterns are a data table.** Each pattern carries its test vectors, assembled at runtime so no complete key-shaped string is committed.
- **No build step.** Node runs the TypeScript directly; imports carry the `.ts` extension.

## Task List

### Phase 1: Foundation and walking skeleton

- [x] Task 1: Tooling for direct TypeScript execution and coverage
- [x] Task 2: Shared contracts
- [x] Task 3: Fixture-repository builder
- [x] Task 4: Safe git invocation and ref resolution
- [x] Task 5: Walking skeleton: `review()` and the trace writer

### Checkpoint A: skeleton runs end to end (owner review)

- [x] `review()` on a fixture repository returns a valid, empty `RunResult` and a valid trace
- [x] Owner reviews the contracts in `packages/shared`, since three later modules build on them (approved 2026-11-24)

### Phase 2: What changed and what can be read

- [x] Task 6: Diff intake: the change set
- [x] Task 7: Exclusions and risk tags
- [x] Task 8: Size limit and risk ordering
- [x] Task 9: Runtime: path validation and file reads
- [x] Task 10: Runtime: list, glob and grep

### Checkpoint B: real change sets and safe reads

- [x] `review()` reports a correct change set for this repository's own history
- [x] Every hostile path and ref in the test list is refused
- [x] Diff and read latency measured and recorded

### Phase 3: Noise gate

- [x] Task 11: Candidate validation and location check
- [x] Task 11b: Pre-existing check (added 2026-12-07)
- [x] Task 12: Fingerprint and merge
- [x] Task 13: Verifier outcome, verification policy and confidence floor
- [x] Task 14: Suppression, cap and gate composition

### Checkpoint C: the gate decides and explains

- [x] The seven steps run in the fixed order, and every dropped item carries a step and a reason

### Phase 4: Stages

- [x] Task 15: Triage rules and the skip path
- [x] Task 16: Running checks and finders with isolation
- [x] Task 17: Verifier wiring, snapshots and usage
- [x] Task 18: Secret scan

### Checkpoint D: stub agents end to end

- [x] With stub finders and a stub verifier: more than five candidates yield five findings, a refuted candidate is dropped, a throwing finder yields a partial run

### Phase 5: Output and command line

- [x] Task 19: Sanitiser
- [x] Task 20: Verdict renderer
- [x] Task 21: Output files and run report
- [x] Task 22: Command line

### Checkpoint E: usable from a terminal

- [x] The command prints a verdict for a real change and writes four valid files

### Phase 6: Hardening and close-out

- [x] Task 23: Coverage floor in CI and the trace-explains-why test
- [x] Task 24: Performance benchmark and runs on real repositories
- [x] Task 25: Close-out

### Checkpoint: Complete (owner review)

- [x] All 43 success criteria pass, each mapped to a test (39 in the approved spec, 4 added on 2026-12-07)
- [x] Owner reviews the module before the next spec starts (approved 2026-12-08)

## Success criteria coverage

| Success criteria | Tasks |
| ---------------- | ----- |
| 1, 11            | 4, 6  |
| 2, 3             | 7     |
| 4                | 8     |
| 5                | 4     |
| 6, 7, 8, 10      | 9     |
| 9                | 9, 10 |
| 12, 13           | 15    |
| 14, 21           | 11    |
| 15, 16           | 16    |
| 17, 18, 19       | 18    |
| 20, 25, 26       | 14    |
| 22, 23           | 13    |
| 24               | 12    |
| 27               | Done  |
| 28, 29           | 20    |
| 30, 31           | 19    |
| 32, 33           | 5, 21 |
| 34               | 23    |
| 35, 36, 37       | 22    |
| 38               | 23    |
| 39               | 24    |
| 40, 41           | 11b   |
| 42               | 20    |
| 43               | 17    |

## Parallelisation

After Task 5, three streams are independent and could run in separate sessions: Phase 2 (diff and runtime), Phase 3 (gate) and Tasks 19 and 20 (rendering). Phase 4 needs Phases 2 and 3. In a single session they run in the order listed.

## Risks and Mitigations

| Risk                                                                                                          | Impact | Mitigation                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Work is lost because there is no remote repository and the container is temporary                             | High   | Owner creates a repository. Until then, a backup archive is sent at every checkpoint.                                               |
| Git output has more edge cases than the parser handles: renames, odd paths, mode changes, no trailing newline | High   | Use `-z` output for paths. Enumerate the cases as fixture tests in Task 6 before writing the parser.                                |
| Git executes something from repository configuration                                                          | High   | One helper with a locked-down environment and `--no-ext-diff --no-textconv`. Task 4 tests a repository configured to run a command. |
| A contract changes after other modules depend on it                                                           | Med    | Owner reviews contracts at checkpoint A. Later changes are ask-first, per the spec.                                                 |
| Node's built-in glob matcher or type stripping misbehaves                                                     | Med    | Task 1 proves both. Fallback is a small dependency, which is an ask-first change.                                                   |
| One git call per file is too slow                                                                             | Med    | Measure at checkpoint B against the 5-second target. Fallback is parsing a single patch.                                            |
| Fingerprints change when a cited line is edited, so suppressions stop matching                                | Low    | Accepted for V1. `eval-harness` measures it later.                                                                                  |
| Key-shaped test strings trip a secret scanner on push                                                         | Low    | Test strings are assembled at runtime from parts.                                                                                   |
| Scope grows during the build                                                                                  | Med    | Anything not in the spec goes to its Deferred list.                                                                                 |

## Open Questions

1. **Where does the code go?** There is still no GitHub repository attached. Until there is, nothing is committed.
2. **How often do you want to review?** The plan asks for you at checkpoint A (contracts) and at the end. At checkpoints B to E I would report and continue unless something fails. Say if you want to approve each one.
