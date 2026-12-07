# ADR-0006: Hold back findings on untouched code unless they name their cause

**Status:** Accepted (owner approved adopting the pre-existing check, 2026-12-07)
**Date:** 2026-12-07
**Deciders:** Project owner

## Context

A reviewer that reads the whole repository keeps finding problems in code the pull request did not write. Reporting them on every pull request is noise: the author cannot be expected to fix the past. Anthropic reports that about 59% of what its own reviewer kept re-flagging was code that predated the change (its own figure, unverified).

But the most valuable findings are also often on untouched lines. A changed function signature breaks a caller in another file. A removed check exposes a handler that was not edited. Dropping everything outside the diff would throw those away.

The rule has to be deterministic, because it sits in the noise gate and its decisions must be explainable from the trace.

## Decision

A candidate is held back as pre-existing when its cited lines are more than three lines from every line the change touched **and** it does not name a touched line as its cause. A candidate may carry a `causedBy` location; if that location is on a touched line, the candidate is kept and the finding shows the cause. The setting `holdBackPreExisting` defaults to on.

## Options Considered

### Option A: Drop anything not on an added line

| Dimension        | Assessment |
| ---------------- | ---------- |
| Complexity       | Lowest     |
| Cost             | None       |
| Scalability      | Fine       |
| Team familiarity | High       |

**Pros:** Trivial and fully deterministic.
**Cons:** Loses every bug the change causes elsewhere, which is the main reason to read beyond the diff. Also drops findings that cite the top of a function when the edit is a few lines below.

### Option B: Let the finder label a finding as pre-existing

| Dimension        | Assessment |
| ---------------- | ---------- |
| Complexity       | Low        |
| Cost             | None       |
| Scalability      | Fine       |
| Team familiarity | Medium     |

**Pros:** The model can judge cause and effect.
**Cons:** The gate would be trusting a model's own label, with nothing to check it against. Not explainable from the trace.

### Option C: Distance from the change, with a checkable cause

| Dimension        | Assessment                                         |
| ---------------- | -------------------------------------------------- |
| Complexity       | Medium: touched ranges, a tolerance, one new field |
| Cost             | None                                               |
| Scalability      | Fine                                               |
| Team familiarity | Medium                                             |

**Pros:** Deterministic. A finding on untouched code survives only by pointing at a changed line, which the gate verifies and the developer can read. The tolerance forgives a citation a few lines off.
**Cons:** A finder that forgets to name the cause loses a real finding. The three-line tolerance is a guess.

## Trade-off Analysis

Option C keeps the cross-file findings Option A discards, and replaces Option B's unverifiable label with a claim the gate can check. Its cost is a new obligation on finders, which is cheap to state in their instructions and visible in the numbers: the eval harness counts what each gate step holds back, so recall lost here shows up as recall lost here.

## Consequences

- Easier: a quiet verdict on pull requests that touch old, imperfect files; an explicit cause on every out-of-diff finding.
- Harder: finders must name the changed line for out-of-diff findings; one more gate step to reason about.
- Lines next to a pure removal count as touched, so a deleted check is not mistaken for untouched code.
- Revisit if: evals show real bugs held back at this step, or the three-line tolerance proves too tight or too loose. Labelling pre-existing findings in the verdict, instead of only holding them back, is deferred.

## Action Items

1. [x] Task 11b in `tasks/todo.md`.
2. [ ] State the `causedBy` obligation in the `review-agents` spec.
3. [ ] Report recall lost at this step in the first eval report.
