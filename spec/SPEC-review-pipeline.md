# Spec: review-pipeline — V1

**Status:** approved by the owner on 2026-11-24, amended with the owner's approval on 2026-12-07 (pre-existing check, result line) and 2026-12-08 (checks run on a skipped change). **Built:** all six phases were finished on 2026-12-08; what differs from the approved text is listed under [As built](#as-built) · **Module id:** `review-pipeline` · **Depends on:** nothing

## Assumptions

Correct any of these before approval; the spec is written on top of them.

1. The first module is `review-pipeline`, not `model-layer`. It needs no API key, and it owns the contracts the other three milestone-1 modules build on.
2. One package per module: this module lives in `packages/pipeline`, with its public contracts in `packages/shared`.
3. Reviews are of a git repository on the local disk, identified by a base ref and a head ref. Git 2.40 or later is on the path.
4. The repository is read from **git objects at the pinned head commit**, not from the working tree (Open Question 1).
5. POSIX only for V1: Linux and macOS. Windows is deferred.
6. This module makes no model call and no network call. Anything that needs a model plugs in as a stage, supplied by `review-agents` later.
7. With no agents plugged in, the pipeline still does a real job: it runs deterministic checks and reports them. That is also the mode the product falls back to when a customer's model budget runs out.
8. TypeScript is run directly by Node 22 (type stripping), so there is no build step in V1.

## Objective

Build the part of a code review that needs no model, and make it the frame every model-driven stage plugs into.

Given a repository and two refs, `review-pipeline` works out what changed, runs deterministic checks, hands the change to whatever finder and verifier stages are plugged in, filters the results down to at most five findings, and renders one verdict with a trace that explains every decision.

**Who uses it**

- `review-agents` plugs finders and a verifier into its stage interfaces.
- `eval-harness` calls its `review()` function and reads the results after each stage.
- `hosted-reviewer` supplies a different runtime behind the same interface.
- A developer runs it from the command line.

**Why it is a separate module.** The noise gate, the path guard and the renderer decide what a developer sees. A silent bug in any of them corrupts every eval number, so they are built and tested without a model in the loop.

**What success looks like.** `review()` runs end to end on a real repository with stub stages, every guard has a test that tries to break it, and the contracts are stable enough for three other modules to build on.

## Tech Stack

| Piece        | Choice                                                                                                                                                                                                          |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language     | TypeScript 7.0, strict, erasable syntax only (no enums, no parameter properties)                                                                                                                                |
| Runtime      | Node 22.18 or later, running `.ts` files directly                                                                                                                                                               |
| Packages     | pnpm 10 workspace                                                                                                                                                                                               |
| Validation   | zod 4, at module boundaries only                                                                                                                                                                                |
| Tests        | Vitest 5                                                                                                                                                                                                        |
| Lint, format | Biome 2.6                                                                                                                                                                                                       |
| Git          | The `git` binary, called with `execFile` and fixed arguments                                                                                                                                                    |
| New dev deps | `@types/node`, `@vitest/coverage-v8`; `micromark` and `micromark-extension-gfm`, used only by the tests that render sanitised text                                                                              |
| Runtime deps | zod only. Argument parsing uses Node's `util.parseArgs`. Glob matching is a small matcher in `runtime/glob.ts`: Node's `path.matchesGlob` skips dot-directories such as `.github`, which a code search must see |

## Commands

```bash
pnpm install --frozen-lockfile
```

```bash
pnpm lint
```

```bash
pnpm format
```

```bash
pnpm typecheck
```

```bash
pnpm vitest run packages/pipeline packages/shared
```

```bash
pnpm test:coverage
```

This is what CI runs: every test, with the coverage floors enforced.

```bash
node packages/pipeline/src/cli.ts review --repo . --base main --head HEAD
```

## Project Structure

```
packages/shared/src/        contracts other modules import
  finding.ts                Candidate, Finding, Evidence, Location (exists; extended here)
  run.ts                    ReviewInput, RunResult, RunReport, UsageRecord
  trace.ts                  trace event envelope and the pipeline's own events
  result-line.ts            the machine-readable last line of a verdict: schema, writer, reader

packages/pipeline/src/
  review.ts                 review(input, stages, options): the only public entry point
  stages.ts                 TriageStage, Check, Finder, Verifier, StageContext
  run-stages.ts             runs checks, finders and the verifier so that none can fail the run
  usage.ts                  sums the usage records stages return
  diff/                     refs -> ChangeSet: files, hunks, exclusions, risk tags
  runtime/                  Runtime interface, GitRuntime, path validation
  checks/                   secret scan
  triage/                   default rule-based triage
  gate/                     location check, merge, threshold, suppression, cap
  render/                   verdict Markdown, sanitiser
  output/                   the four files a run writes
  trace/                    JSONL writer
  cli.ts                    command line entry
  testing/                  fixture-repository builder, stub stages, hostile text (for tests, here and in other modules)
  bench.test.ts             the 150-file benchmark
  criteria.test.ts          checks the table that maps each success criterion to a test

Tests sit beside the file they test: gate/threshold.ts, gate/threshold.test.ts.
```

## Interfaces at the boundary

These are the contracts other modules depend on. Changing one after approval is an ask-first change.

```ts
// The only public entry point. Stages default to the deterministic set.
export function review(
  input: ReviewInput,
  stages?: Partial<Stages>,
  options?: {
    signal?: AbortSignal; // lets the caller stop a run, for example on a newer push
    stageTimeoutMs?: number; // how long one stage may run; five minutes by default
    allowedLinkHosts?: readonly string[]; // hosts the verdict may link to; none by default
  },
): Promise<RunResult>;

export interface ReviewInput {
  repoPath: string;
  base: string; // any ref; resolved to a commit
  head: string;
  outDir?: string; // findings.json, verdict.md, report.json, trace.jsonl are written here
  gate?: Partial<GateConfig>;
  limits?: Partial<Limits>; // the size limit: 150 files and 4,000 changed lines by default
}

export interface Stages {
  triage: TriageStage; // default: rules on file paths
  checks: Check[]; // default: [secretScan]
  finders: Finder[]; // default: []
  verifier: Verifier | null; // default: null
}

// Read-only by construction: there is no write, exec or network method to misuse.
export interface Runtime {
  readFile(
    path: string,
    opts?: { ref?: "head" | "base"; startLine?: number; endLine?: number },
  ): Promise<FileRead>;
  // Each result says whether it was cut at a limit, or why it failed.
  listDir(path: string): Promise<DirListing>;
  glob(pattern: string, opts?: { maxResults?: number }): Promise<GlobResult>;
  grep(pattern: string, opts?: { glob?: string; maxResults?: number }): Promise<GrepResult>;
}

export interface StageContext {
  runtime: Runtime;
  changeSet: ChangeSet;
  depth: "standard" | "deep";
  trace: TraceWriter;
  signal: AbortSignal; // stages must stop when it fires
}

export interface Finder {
  name: string;
  find(ctx: StageContext): Promise<{ candidates: unknown[]; usage?: UsageRecord[] }>;
}

export interface Verifier {
  verify(
    candidates: Candidate[],
    ctx: StageContext,
  ): Promise<{ verdicts: VerifierVerdict[]; usage?: UsageRecord[] }>;
}

export interface RunResult {
  runId: string;
  status: "complete" | "partial" | "skipped" | "failed";
  findings: Finding[]; // what would be posted: at most GateConfig.maxFindings
  heldBack: { count: number; byStep: Record<GateStep, number> };
  verdictMarkdown: string;
  report: RunReport; // stage timings, exclusions, summed usage
  snapshots: { candidates: Candidate[]; afterVerifier: Candidate[]; afterGate: Finding[] };
}
```

Three points about these contracts:

- **Finder output is `unknown[]`.** The pipeline validates every candidate against the `Candidate` schema and drops what fails, so a model's malformed output can never reach the gate.
- **The pipeline computes the fingerprint,** from the candidate's category, its path and the whitespace-normalised text of the cited lines. Line numbers are left out so the fingerprint survives a later push.
- **`UsageRecord` is defined here and filled by stages.** The pipeline only sums it. `model-layer` will emit records in this shape; its spec confirms the fields.

`Verification` in the existing `Finding` contract gains one value, `deterministic-check`, for findings produced by a check.

`Candidate` and `Finding` carry an optional `causedBy` location: the changed line that causes a problem which itself sits on a line the change did not touch.

## Code Style

```ts
// gate/threshold.ts
import type { Finding } from "@bugbunny/shared";
import type { Dropped, GateStepResult } from "./types.ts";

/**
 * Drops findings below the confidence floor.
 * Deterministic checks are exempt: a pattern match is not a guess.
 */
export function applyThreshold(
  findings: readonly Finding[],
  minConfidence: number,
): GateStepResult {
  const kept: Finding[] = [];
  const dropped: Dropped[] = [];
  for (const finding of findings) {
    if (finding.verifiedBy === "deterministic-check" || finding.confidence >= minConfidence) {
      kept.push(finding);
    } else {
      dropped.push({
        finding,
        step: "threshold",
        reason: `confidence ${finding.confidence} below ${minConfidence}`,
      });
    }
  }
  return { kept, dropped };
}
```

- Pure functions over plain data. Each gate step takes findings and returns what it kept and what it dropped, with a reason.
- No classes for data. Interfaces and discriminated unions.
- Expected outcomes are return values. Exceptions are for bugs and broken preconditions.
- zod parses at the boundary (CLI arguments, stage output, files read from disk). Inside the module, types are trusted.
- Clock and id generator are injected, so every test is deterministic.
- Named exports only. File names in kebab-case. Imports carry the `.ts` extension.
- No `any`, no non-null assertions, no lint suppressions without a comment saying why.
- Comments say why, not what.

## Testing Strategy

Vitest, tests beside the code, no network and no model anywhere in this module.

| Concern                | Level       | How                                                                                                           |
| ---------------------- | ----------- | ------------------------------------------------------------------------------------------------------------- |
| Diff intake            | Unit        | Fixture repositories built at test time with real git: renames, deletions, binary files, lockfiles            |
| Runtime and path guard | Unit        | Hostile inputs: `..`, absolute paths, NUL bytes, leading dashes, symlink entries, submodules                  |
| Git invocation         | Unit        | A fixture repo with a textconv driver and an external diff driver configured; neither may execute             |
| Each gate step         | Unit        | One test file per step, plus a test of the fixed order                                                        |
| Secret scan            | Unit        | Planted key-shaped strings and near-misses. Test strings are assembled at runtime, never committed whole      |
| Renderer and sanitiser | Snapshot    | Mentions, raw HTML, images, off-allowlist links, unbalanced code fences, oversized text                       |
| `review()` end to end  | Integration | Stub finders and verifier: clean run, more than five findings, a refuted candidate, a throwing finder, a skip |
| Trace                  | Integration | For a posted and a dropped candidate, the trace alone states why                                              |
| CLI                    | Integration | Exit codes and written files, by spawning the real command on a fixture repository                            |

**Coverage:** at least 90% of lines in `gate/`, `runtime/`, `diff/` and `render/`. No target for `cli.ts`.

Implementation is test-first: the failing test is written before the code it tests.

## Boundaries

**Always**

- Run lint, typecheck and tests before a task is called done.
- Call git with `execFile`, fixed arguments, `--no-ext-diff` and `--no-textconv`. Validate refs before use.
- Validate everything that crosses the module boundary with zod.
- Give every guard a test that tries to defeat it.
- Mark truncation. A file, diff or verdict that was cut says so.
- Update this spec in the same change when behaviour changes.

**Ask first**

- Adding a runtime dependency.
- Changing a contract in "Interfaces at the boundary" after approval.
- Changing a gate default (confidence floor, cap, verification policy). These are product behaviour.
- Changing CI configuration or the package layout.

**Never**

- Add a write, exec or network capability to `Runtime`, or pass one to a stage.
- Make a model call or a network call from this module.
- Read review configuration from the head side of a change.
- Render "All clear" for a run that is partial or failed.
- Invoke a shell, or build a git command by string concatenation.
- Commit a real secret, or a complete key-shaped string, in a fixture.
- Skip, delete or weaken a failing test without approval.

## Success Criteria

Each is a test or a measurable check.

**Diff intake**

1. Given a repository and two refs, `review()` produces a change set listing each changed file with its status, hunks and head-side line numbers, computed from the merge base.
2. Lockfiles, generated files, vendored and build directories, minified files and binary files are excluded from review and listed in the report with the reason.
3. Each reviewable file carries risk tags from path rules (authentication, authorisation, payments, migrations, environment and configuration, API routes).
4. A change over the size limit (default 150 files or 4,000 changed lines) is reviewed in risk order up to the limit, the run is marked `partial`, and the verdict names the files not reviewed.
5. A ref that does not resolve, or that begins with a dash, is rejected before git is asked to do any work.

**Runtime**

6. `GitRuntime` returns file content exactly as committed at the pinned commit, whatever the state of the working tree.
7. A path that is absolute, contains `..` or a NUL byte, or begins with a dash is refused.
8. A symlink entry is returned as its link text and flagged, never followed. A submodule entry is reported as unreadable.
9. A file over the read limit (default 256 KB) is returned truncated and flagged. Grep and glob results over their limits are cut and flagged.
10. The `Runtime` interface exposes exactly four methods, and a test fails if a fifth is added.
11. A repository configured with an external diff driver and a textconv filter is reviewed without either command running.

**Stages and triage**

12. With default stages, a change touching only documentation or excluded files is given depth `skip`: no finder or verifier is called. Deterministic checks still run. The run ends as `skipped` unless a check reported a finding, in which case it ends as `complete` with that finding. (Amended 2026-12-08: checks used to be skipped too, which let a key pasted into a README through.)
13. A change touching a high-risk path is given depth `deep`; anything else reviewable is `standard`.
14. A candidate that fails the `Candidate` schema is dropped and counted. The run continues.
15. A finder that throws or exceeds its deadline does not fail the run. The run is marked `partial` and the trace records the error.
16. When the abort signal fires, the run stops starting new work and returns what it has, marked `partial`.

**Deterministic checks**

17. The secret scan reports key-shaped strings on added lines for at least these formats: AWS access key ids, GitHub tokens, Stripe live keys, Slack tokens, Google API keys, Anthropic and OpenAI keys, and PEM private key headers.
18. The same strings on removed or unchanged lines are not reported. Documented placeholder forms are not reported.
19. A secret finding never contains the full secret: the rendered text shows a prefix and a mask.

**Noise gate**

20. The gate applies its steps in this fixed order, and each dropped item records the step and a reason: location check, pre-existing check, verifier outcome, merge, confidence floor, suppression, cap.
21. A finding whose cited path or line does not exist at the head commit is dropped.
22. A refuted candidate is never in `findings`.
23. With the default policy, a finder candidate that no verifier confirmed is held back. Findings from deterministic checks are exempt.
24. Two candidates with the same fingerprint, or the same category and overlapping lines in one file, become one finding with the higher severity and both sources recorded.
25. A finding matching the suppression store is dropped, unless its category is in the critical list.
26. At most `maxFindings` (default 5) findings are returned, ordered by severity then confidence, and `heldBack` counts the rest by step.
27. A verified blocker with no evidence cannot be constructed (enforced by the contract; exists today).

**Output**

28. The verdict is one Markdown document: a summary line, each finding with location, explanation and evidence, and the held-back count.
29. A complete run with no findings renders "All clear". A partial or failed run never does; it renders "Review incomplete" with the reason.
30. User mentions are neutralised, raw HTML and images are removed, links to hosts outside the allowlist become plain text, and code fences are balanced.
31. The verdict stays under 20,000 characters. Text cut to fit is marked.
32. `findings.json`, `report.json` and every trace line validate against their schemas.

**Trace**

33. Every run writes one JSON line per event: run start and finish, change set, triage decision, each check finding, each candidate, each verifier verdict, each gate decision, each error.
34. For any candidate, the trace alone states whether it was posted and, if not, which step dropped it and why.

**Command line**

35. `review --repo <path> --base <ref> --head <ref>` prints the verdict and writes the four output files.
36. Exit code 0 means no finding at or above `--fail-on` (default `high`); 1 means at least one; 2 means a usage error or a failed run.
37. `--json` prints the `RunResult` as JSON and nothing else on standard output.

**Quality**

38. Lint, typecheck and all tests pass in CI, with the coverage floor met.
39. With stub stages, a 150-file change is processed in under 5 seconds on the CI runner. This target is provisional until first measured.

**Added on 2026-12-07**

40. By default, a candidate is held back at the pre-existing step when its cited lines are more than three lines from every line the change touched and it names no changed line as its cause. `heldBack` counts it.
41. A candidate on an untouched line that names a touched line as its cause (`causedBy`) is kept, and the finding carries that cause. A `causedBy` that is not on a touched line does not rescue it.
42. The verdict ends with one machine-readable line, an HTML comment named `bugbunny-result`, carrying the run status, the count of findings by severity, the held-back count and the head commit. It parses against a published schema.
43. The validation, location and pre-existing checks run before the verifier is called, so the verifier is never asked about a candidate that is going to be dropped anyway.

## Out of Scope (Deferred)

- **Model-driven triage, finders, the verifier, fix prompts.** Belong to `review-agents`.
- **Cost calculation and budgets.** Belong to `model-layer`; this module only sums the usage records stages return.
- **Recall, precision and thresholds.** Belong to `eval-harness`.
- **Posting to GitHub, inline comments, incremental review since the last reviewed commit.** Belong to `hosted-reviewer`.
- **A working-tree or sandbox runtime.** Arrives with `hosted-reviewer`, behind the same interface.
- **Checks that execute code:** type checking, linters, Semgrep, Gitleaks. They need a sandbox.
- **A repository configuration file.** V1 takes options from the caller. A config file must be read from the base side and needs its own design. Its trust anchor cannot be branch protection, which solo repositories rarely have.
- **Suppression by similarity to past dismissals.** V1 matches exact fingerprints and categories from a JSON file. Embeddings come with the hosted store.
- **Dropping cleanup-only findings by default** (style, formatting, anything CI enforces), through a default list of category areas in the gate configuration. Parked from the same source.
- **Triage that looks at what changed, not only where.** Path rules send 40 to 50% of real commits deep, mostly for version bumps in `package.json`, pinned-action bumps in CI workflows and the word `middleware` (experiment 001). Narrowing them trades cost against missed bugs, which needs `eval-harness` to measure. An input to the `review-agents` spec.
- **A different exit code for a partial run.** The command exits 0 for a partial run with no finding at the threshold, as criterion 36 is written. A CI job that gates on the exit code alone would pass a review that did not finish.
- **Secret scan of files whose lines are not loaded.** The scan reads the added lines the change set loads. It does not see excluded files (lockfiles, generated or vendored code) or files left out by the size limit. Found while building Task 18. Closing it means loading added lines for those files without handing them to the finders.
- **Windows.** Path handling is POSIX only.
- **Other version control systems.**

## Decisions

The open questions in the draft were settled when the owner approved the spec on 2026-11-24.

1. **Files are read from git objects at the pinned commit,** not from the working tree. Recorded in ADR-0005.
2. **Candidates that no verifier checked are held back by default.** Findings from deterministic checks are exempt.
3. **V1 ships a built-in secret scan** with a small set of high-precision patterns and no entropy guessing. Wrapping Gitleaks waits for the sandbox.
4. **Gate defaults start at a confidence floor of 0.7 and a cap of 5.** Both are placeholders until `eval-harness` can tune them.
5. **The product is named `bugbunny`.** The owner chose the name on 2026-12-07, replacing the working name `review-qa`. It is the package scope and the command name. The module id `review-qa-loop` keeps its name: module ids are fixed by the capability map and describe the review and QA loop, not the product.
6. **A pre-existing check and a machine-readable result line join V1.** Adopted on 2026-12-07 from the Claude Ship teardown (`docs/research/claude-ship-takeaways.md`). The check holds back findings on code the change did not touch, unless the finding names the changed line that causes it; ADR-0006 records why. It adds a gate step, a `holdBackPreExisting` gate setting that defaults to on, and an optional `causedBy` location on candidates and findings. Labelling pre-existing findings in the verdict when the setting is off is not in V1.

## As built

The module was built between 2026-11-24 and 2026-12-08. This is where the result differs from, or goes beyond, the approved text. Items marked **owner** changed something the owner approves; the rest are choices within the approved scope.

1. **Criterion 12 was amended** (**owner**, approved 2026-12-08). Deterministic checks run on a change that triage skips. Before, a key pasted into a README in a documentation-only change was missed.
2. **`review()` takes a third argument.** `signal` stops a run, `stageTimeoutMs` is how long one stage may run (five minutes by default), `allowedLinkHosts` is where a verdict may link. The stage deadline was first planned as a field of the shared `Limits` contract and made a caller option instead, which left the contract alone.
3. **Raw HTML is escaped, not removed** (**owner**: the wording of criterion 30 still says "removed"). Every `<` and `&` outside code is written as a character reference, so the text is shown and nothing is live. Removal can be defeated by a nested tag and mangles text such as `a < b`. An image becomes its description followed by its address as code.
4. **The sanitiser does more than criterion 30 lists.** It also stops untrusted text from adding a heading, a link definition, a table or inline maths, breaks issue references as it does mentions, and removes invisible and direction-changing characters. Five of these came from rendering its output with a real Markdown renderer, which found ways through that the hand-written tests had not (the commit message of Task 19 lists them).
5. **No link is allowed by default.** The allowlist of criterion 30 starts empty; a caller names the hosts.
6. **Documentation is reviewed last when a change is over the size limit.** Criterion 4 says "in risk order"; the order is high-risk paths, API routes, other code, then documentation. Found and fixed in experiment 001.
7. **The result line's schema is in `packages/shared`** (`result-line.ts`), with a writer and a reader, as criterion 42 asks for a published schema. The reader takes the last line of a verdict only, so a look-alike line planted in a finding is ignored.
8. **A run whose files cannot be written is reported as failed.** The output directory is created before any work is done.
9. **`findings.json` holds** the run id, the status, the findings, the held-back counts and the snapshots after each stage. The verdict and the report have files of their own.
10. **The command has three options beyond the spec:** `--out` (default `.bugbunny`), `--suppressions` and `--link-host`.
11. **Usage is summed per stage, tier and model,** not per tier alone, so a report can say what each stage cost.
12. **Runtime results carry their own flags.** `listDir`, `glob` and `grep` return an object that says whether the result was cut or why it failed, not a bare list.
13. **The benchmark target stands.** Criterion 39 was provisional; the measured figure is about 1.2 seconds against 5.

Evidence that it works: [`packages/pipeline/README.md`](../packages/pipeline/README.md) maps each of the 43 criteria to a test, and [`docs/experiments/001-pipeline-on-real-repos.md`](../docs/experiments/001-pipeline-on-real-repos.md) records 416 real commits reviewed without a failure.

## Open Questions

None.
