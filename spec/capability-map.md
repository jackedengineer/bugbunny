# Capability Map: review-qa

**Status:** approved by the owner on 2026-11-24. Module ids are now fixed.

The product bundles several capabilities that can be built, tested and replaced separately, so each gets its own spec. Module ids are fixed once approved.

| Module id         | Responsibility                                                                                                                            | Depends on                       | Milestone |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | --------- |
| `model-layer`     | One interface for every model call: provider client, prompt caching, schema-constrained output, pricing, per-run budget, refusal handling | —                                | 1         |
| `review-pipeline` | Everything in a review that needs no model: diff intake, read-only runtime, deterministic checks, noise gate, renderer, trace, CLI        | —                                | 1         |
| `eval-harness`    | Measures a reviewer: case format, repository cache, deterministic graders, reports, comparison, thresholds                                | `review-pipeline`                | 1         |
| `review-agents`   | The model-driven stages: triage, agent loop, finders, verifier                                                                            | `model-layer`, `review-pipeline` | 1         |
| `hosted-reviewer` | Runs the reviewer on real pull requests: GitHub App, API, verdict workflow, sandbox runtime, model proxy                                  | `review-agents`                  | 2         |
| `qa-runner`       | Plain-English flows against a running app: executor with cached replay, failure triage, video and trace                                   | `model-layer`                    | 3         |
| `review-qa-loop`  | Joins the two halves: diff picks the flows, review claims become runtime probes, evidence returns to the verdict; ship-safe checks        | `hosted-reviewer`, `qa-runner`   | 4         |

**Build order:** `model-layer`, `review-pipeline` → `eval-harness` → `review-agents` → `hosted-reviewer` → `qa-runner` → `review-qa-loop`

## Boundaries between modules

- **`review-pipeline` owns the `Finding` contract and the stage interfaces.** `review-agents` plugs into those stages; the pipeline runs and is tested without it, using stub stages.
- **`eval-harness` calls only the pipeline's public `review()` entry point.** It is built before `review-agents`, so the first finder is measured from its first run. It is how `review-agents` is verified, not something `review-agents` imports.
- **`model-layer` knows nothing about reviews or flows.** Both `review-agents` and `qa-runner` consume it.
- **`hosted-reviewer` adds a sandbox-backed runtime behind the interface `review-pipeline` defines.** The agents do not change when they move from a laptop to a sandbox.
- **`qa-runner` owns the flow file contract.**

## Deferred modules

Not specified until `review-qa-loop` passes its gate.

- `client-app`: one Expo codebase for web, iOS and Android.
- `billing`: flat plans through Stripe.
- `open-runner`: the same agent package as a GitHub Action.

## What to check when reviewing this map

1. Are the module boundaries right, in particular the split between `review-pipeline` and `review-agents`?
2. Is the build order right: the evaluated core first, hosted infrastructure second (ADR-0001)?
3. Is anything deferred that you want sooner, or included that should wait?
