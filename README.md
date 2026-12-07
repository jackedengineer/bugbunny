# bugbunny

A code reviewer and a QA agent that share one verdict per pull request, built for solo developers and teams under ten.
The reviewer proposes what might be broken; the QA agent runs the app and proves it; only verified findings reach the developer.

**Status:** building `review-pipeline`. Phases 1 to 3 of 6 are done (tasks 1 to 14): `review()` computes the change set, the read-only runtime reads a pinned commit, and the noise gate filters candidates in seven fixed steps. Next is Phase 4, which wires checks, finders and the verifier into `review()`.

## How this project is run

Spec first, following the `spec-driven-development` skill: capability map, then for each module a spec, a plan, tasks and implementation. Each step is reviewed before the next starts.

| Read this                                          | For                                                               |
| -------------------------------------------------- | ----------------------------------------------------------------- |
| [`spec/capability-map.md`](spec/capability-map.md) | The modules, what each depends on, and the build order            |
| [`docs/charter.md`](docs/charter.md)               | The six rules every change is held to, scope, and milestone gates |
| [`docs/adr/`](docs/adr/)                           | Decisions, the options that lost, and what would reopen them      |
| [`docs/experiments/`](docs/experiments/)           | Lab notebook: every agent change and what it did to the numbers   |
| [`docs/drafts/`](docs/drafts/)                     | Unapproved drafts that feed the module specs                      |

## Layout

```
apps/                 (milestone 2 onward) API on Workers, Expo app
packages/
  shared/             contracts every agent and surface share (Finding, ...)
  agent/              (milestone 1) reviewer agents, model layer, runtime adapters
  evals/              (milestone 1) cases, graders, runner, reports
spec/                 capability map and module specs
docs/                 charter, decisions, experiments, drafts
```

## Commands

```bash
pnpm install
```

```bash
pnpm lint
```

```bash
pnpm typecheck
```

```bash
pnpm test
```

Tests replay recorded model responses and spend no tokens. Evals call a real model and cost money; they are run on purpose, never on every push.
