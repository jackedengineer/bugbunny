# bugbunny

A code reviewer and a QA agent that share one verdict per pull request, built for solo developers and teams under ten.
The reviewer proposes what might be broken; the QA agent runs the app and proves it; only verified findings reach the developer.

**Status:** two modules are built. `review-pipeline` is approved: the `review` command works end to end, its 43 success criteria are mapped to tests in [`packages/pipeline/README.md`](packages/pipeline/README.md), and it has been run over 416 real commits ([experiment 001](docs/experiments/001-pipeline-on-real-repos.md)). `model-layer` is built and waiting for two things: its live check against the real API, which needs a model key, and the owner's review. It is one typed, priced and capped way to call a model ([`packages/model/README.md`](packages/model/README.md)). No finder or verifier exists yet, so today the only findings are leaked keys. Next: `eval-harness`, which measures a reviewer. Its [spec](spec/SPEC-eval-harness.md) is drafted, revised around real bugs from the owner's own projects, and waits for approval.

## How this project is run

Spec first, following the `spec-driven-development` skill: capability map, then for each module a spec, a plan, tasks and implementation. Each step is reviewed before the next starts.

| Read this                                          | For                                                               |
| -------------------------------------------------- | ----------------------------------------------------------------- |
| [`spec/capability-map.md`](spec/capability-map.md) | The modules, what each depends on, and the build order            |
| [`docs/charter.md`](docs/charter.md)               | The six rules every change is held to, scope, and milestone gates |
| [`docs/adr/`](docs/adr/)                           | Decisions, the options that lost, and what would reopen them      |
| [`docs/experiments/`](docs/experiments/)           | Lab notebook: every agent change and what it did to the numbers   |
| [`docs/drafts/`](docs/drafts/)                     | Unapproved drafts that feed the module specs                      |

## Try it

```bash
pnpm install
```

```bash
pnpm bugbunny review --repo . --base main --head HEAD
```

It prints the verdict and writes `findings.json`, `verdict.md`, `report.json` and `trace.jsonl` to `.bugbunny/`. The exit code is 0 for nothing at or above `--fail-on` (default `high`), 1 for at least one finding, and 2 if the review could not run. `--help` lists the options.

## Layout

```
packages/
  shared/             contracts every module shares: Finding, RunResult, the trace, the result line
  pipeline/           review-pipeline: diff intake, read-only runtime, checks, noise gate, verdict, command
  model/              model-layer: one way to call a model, with prices, a hard budget and usage records
spec/                 capability map and module specs
tasks/                the plan and the task list for the module being built
docs/                 charter, decisions, research, experiments, drafts
.claude/skills/       the skills this project is built with, vendored
```

Later modules add `packages/` for the evals and the agents, and `apps/` for the API and the Expo app. The capability map has the order.

## Commands

```bash
pnpm lint
```

```bash
pnpm typecheck
```

```bash
pnpm test
```

```bash
pnpm model:smoke
```

The last one is the live check of the model layer. It calls the real API with your key (`ANTHROPIC_API_KEY`) and spends a few cents at most, under a hard budget of $0.50. It is run by hand, never by CI.

Tests make no network or model calls. The sanitiser is also fuzzed against a real Markdown renderer on every run; `BUGBUNNY_FUZZ_ROUNDS=120000 pnpm test` digs deeper. Evals, when they exist, will call a real model and cost money, so they are run on purpose and never on every push.
