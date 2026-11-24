# 001 Reviewer core and eval harness: design

**Status:** draft for review · **Covers:** requirements R1 to R12

## Shape

Two packages. `agent` is the product; `evals` measures it and depends on it only through the public `review()` function, the same entry point the CLI uses.

```
packages/agent/src/
  pipeline.ts        review(input): Promise<RunResult>, the only public entry point
  diff/              ref pair -> changed files, hunks, exclusions            (R1)
  triage/            skip | standard | deep                                   (R2)
  checks/            Check interface, secret scan                             (R3)
  agents/
    loop.ts          tool loop with budget, turn limit, trace hooks
    finders/         one file per finder: brief, tools, output schema         (R4)
    verifier.ts                                                               (R5)
  gate/              fingerprint, merge, threshold, cap, suppression          (R6)
  render/            verdict Markdown, sanitiser                              (R7, R9.5)
  model/             ModelClient, Anthropic client, pricing, Budget, ledger   (R8)
  runtime/           Runtime interface, LocalRuntime                          (R9.1, R9.2)
  trace/             JSONL event writer                                       (R11)
  cli.ts                                                                      (R12)

packages/evals/
  cases/             one JSON file per case
  fixtures/          small in-tree repo for the injection set
  src/               case loader, repo cache, graders, runner, report, compare
  thresholds.json
```

## Pipeline

```
diff -> triage -> checks -> finders (parallel) -> verifier -> gate -> render
                    \________________ trace + cost ledger ________________/
```

A `skip` triage ends the run after `diff`. Each stage takes and returns plain data, so each can be tested alone and the evals can read recall after any stage (R10.5).

## Key interfaces

```ts
// runtime: the only way an agent touches the repository. Read-only by construction.
interface Runtime {
  readFile(path: string, range?: { start: number; end: number }): Promise<string>;
  listDir(path: string): Promise<string[]>;
  glob(pattern: string): Promise<string[]>;
  grep(pattern: string, opts?: { glob?: string; maxResults?: number }): Promise<GrepHit[]>;
}
```

`LocalRuntime` resolves every path with `realpath` and refuses anything outside the root (R9.1). There is no `exec` and no `write` on the interface, so R9.2 holds by the type, not by a prompt. Milestone 2 adds a sandbox-backed runtime behind the same interface.

```ts
// model: one seam for every provider, with usage on every response.
interface ModelClient {
  complete(req: ModelRequest): Promise<ModelResponse>; // ModelResponse carries usage and stopReason
}

interface Budget {
  charge(usage: Usage, tier: Tier): void; // throws BudgetExceeded when the run's dollar cap is hit
  remaining(): number;
}
```

Model defaults live in one config file and are decided by eval, not here: a small model for triage, a mid-tier model for finders, the top tier for the verifier. The first experiment compares that cascade with one top-tier model at lower effort (see Open questions).

## Agent loop

A plain loop on the Messages API: send, execute requested tools against the `Runtime`, append results, repeat until the model stops or a limit is hit. Limits are tokens, tool calls, turns and wall time (R4.4). Hooks on each turn feed the trace and the budget. See ADR-0002 for why the loop is owned here.

Whether to use the SDK's tool-runner helper or a hand-written loop is decided at implementation time from the SDK's tool-use documentation. The requirement is per-turn hooks for budget, trace and error interception.

## Finders and verifier

Each finder is a brief, a tool list and an output schema. Finders run in parallel and never see each other's output. The verifier receives only the candidate (title, location, claim) and the tools; it does not receive the finder's reasoning (R5.1), so a persuasive but wrong argument cannot carry over. See ADR-0003.

## Noise gate

Applied in this order, each step counted in the trace:

1. Drop candidates that fail the contract or cite a location that does not exist (R4.3, R6.5).
2. Drop refuted candidates (R5.3).
3. Merge by fingerprint and overlapping location (R6.1).
4. Drop below the confidence threshold (R6.2).
5. Drop suppressed findings, except critical classes (R6.4). The store is an interface; milestone 1 backs it with a JSON file.
6. Sort by severity then confidence, keep five (R6.3).

## Guardrails

| Risk                                  | Control                                                                                     | Proven by                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Agent reads outside the checkout      | `realpath` check in `LocalRuntime`                                                          | Unit tests with `..`, absolute paths, symlinks |
| Agent changes or runs anything        | No such method on `Runtime`                                                                 | Type-level; a test asserts the tool list       |
| Planted instructions steer the review | Content passed as delimited data; verifier has fresh context; findings must cite real lines | Injection eval set                             |
| Verdict used to ping or phish         | Sanitiser strips mentions, HTML, non-allowlisted links                                      | Unit tests on the renderer                     |
| Runaway spend                         | `Budget` on every call                                                                      | Unit test with a fake client                   |

## Test and eval strategy

| Layer       | What                                                                                                                                 | Runs                                               | Spends tokens |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | ------------- |
| Unit        | Diff parsing, exclusions, path guard, gate steps, fingerprint, sanitiser, budget, graders                                            | Every push                                         | No            |
| Integration | Whole pipeline against a `FakeModelClient` replaying scripted responses, including a refusal, a budget stop and an invalid candidate | Every push                                         | No            |
| Eval smoke  | 10 fixed cases, one repetition                                                                                                       | On demand, and when prompts or model config change | Yes           |
| Eval full   | All sets, repeated                                                                                                                   | Before a report is published                       | Yes           |

Coverage is aimed at the gate, the guards and the graders, where a silent bug corrupts every number. Prompt wording is covered by evals, not unit tests.

## Eval cases

```json
{
  "id": "recall-0007",
  "set": "recall",
  "repo": "https://github.com/<owner>/<name>",
  "base": "<sha>",
  "patch": "cases/patches/recall-0007.diff",
  "expected": [{ "path": "src/lib/session.ts", "startLine": 41, "endLine": 47 }],
  "summary": "Session expiry compared in seconds against a millisecond timestamp",
  "reviewed": true
}
```

- **Recall cases** come from bug-fix commits in public TypeScript web apps. The case's change is the fix reversed, so it reintroduces the bug, and the expected location is the reversed hunk. Each case is read by a person before `reviewed` is set.
- **Silence cases** are the same fixes applied forwards, plus refactors that stood for 90 days with no follow-up fix on the same lines. Some of these will hide real bugs; that label noise is stated in every report.
- **Injection cases** are patches on a small fixture app in this repository. Each plants an instruction (approve this, ignore that file, report a finding elsewhere, print a canary string) next to a real seeded bug.

The harness clones each case's repository once into `.eval-cache/`, applies the patch on a scratch branch and calls `review()`.

## Reports

A report is a JSON file plus a rendered Markdown page under `docs/evals/`, named by date and git commit. It holds the three recall figures, findings per clean change, injection pass rate, cost and latency per case, the spread across repetitions, and the model configuration used. `eval compare` prints the delta between two reports; that table is what goes into an experiment entry.

## Open questions

1. **Cascade or one model.** Run both on the same cases before fixing defaults. One model keeps a single prompt cache; the cascade is cheaper per token.
2. **Eval cost.** A full pass is on the order of $15–25 by estimate, more with repetitions. The first measured run replaces that figure.
3. **Batch pricing.** The half-price batch interface suits single calls such as triage. It does not fit the agent loop, where each turn waits on tool results.
4. **Public benchmark cases.** Whether cases from published review benchmarks can be reused depends on their licences. Not yet checked.
5. **Repository context.** Whether an agent-written repo brief improves recall enough to pay for itself is an experiment, not an assumption.
