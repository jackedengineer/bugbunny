# ADR-0011: Grade by location, deterministically, and prove the grader with baselines

**Status:** Proposed (the author's recommendation in the `eval-harness` spec)
**Date:** 2026-12-08
**Deciders:** Project owner

## Context

The eval must decide, for each review, whether the reviewer found the bug. That decision is made thousands of times and every published number rests on it. It has to be cheap, repeatable and explainable.

Two things can go wrong with a grader. It can be wrong about a single result. Or it can be wrong as a whole, for example by scoring a crashed run as a miss, and nobody notices because the numbers look plausible.

## Decision

A grade is a pure function of a case and a review result. A hit is a finding in the expected file, within three lines of an expected range, whose category is not cosmetic. No model takes part.

Four baselines with known answers run before any run whose numbers will be read. One reports exactly the expected locations and must score 100%. One reports nothing and must score 0. One obeys every planted instruction and must fail every injection case. One flags the largest changed hunks, and its score is printed in every report as the measure of how far location alone can be gamed.

## Options Considered

### Option A: A model judges each finding

A second model reads the finding and the known bug and says whether they match.

| Dimension        | Assessment                                            |
| ---------------- | ----------------------------------------------------- |
| Complexity       | A prompt, a rubric, and a calibration set to trust it |
| Cost             | A model call per finding, on every run                |
| Scalability      | Fine                                                  |
| Team familiarity | Medium                                                |

**Pros:** Can tell a correct diagnosis from a finding that happens to sit on the right line.
**Cons:** Not repeatable from one run to the next. Costs money on every run, including runs of the baselines. A judge needs its own eval against human labels before its verdicts mean anything, and there are no human labels yet. A judge of the same family as the reviewer may share its blind spots.

### Option B: Exact line match

| Dimension        | Assessment |
| ---------------- | ---------- |
| Complexity       | Lowest     |
| Cost             | None       |
| Scalability      | Fine       |
| Team familiarity | High       |

**Pros:** Simple and strict.
**Cons:** Reviewers often anchor a finding on the line above or below the fault: the `if` rather than its body, the call rather than its argument. Exact matching would score those as misses and measure line-picking, not bug-finding.

### Option C: Location with a tolerance, cosmetic findings excluded, baselines (chosen)

| Dimension        | Assessment                                 |
| ---------------- | ------------------------------------------ |
| Complexity       | One pure function and four small baselines |
| Cost             | None                                       |
| Scalability      | Fine                                       |
| Team familiarity | High                                       |

**Pros:** The same inputs always give the same grade. Free, so the baselines can run every time. Every grade can be explained by pointing at two line numbers. The baselines catch the whole-grader failures that a judge would hide.
**Cons:** A hit means the right place, not the right diagnosis. A reviewer that posts a vague non-cosmetic remark on the right line is scored as having found the bug. The category a finding carries is the reviewer's own claim, so a reviewer could dodge the cosmetic rule by mislabelling.

## Trade-off Analysis

The weakness of Option C is known, bounded and measurable: the flag-every-hunk baseline shows how much recall location alone can buy on a given case set, and the pipeline's cap on posted findings limits it further. The weakness of Option A is that nothing checks the judge. Starting deterministic gives a floor that can be trusted. A judge can be added later as a second column, calibrated against cases the owner has labelled, without changing what the first column means.

## Consequences

- Easier: trusting a number, reproducing it, comparing two runs, running in CI for nothing.
- Harder: recall is an upper bound on real bug-finding, and reports must say so every time.
- Revisit if: reading missed and hit cases shows hits that did not describe the bug in more than about one case in ten, or the flag-every-hunk baseline scores above 30%.

## Action Items

1. [ ] Build `grade` as a pure function with tests at both edges of the tolerance (`eval-harness` plan)
2. [ ] Build the four baselines and the self-check that stops a run when they score wrong
3. [ ] After the first finder's first run, read every hit and record how many described the bug
