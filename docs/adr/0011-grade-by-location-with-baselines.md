# ADR-0011: Code decides whether a bug was located, a person decides whether it was caught

**Status:** Proposed (the author's recommendation in the `eval-harness` spec)
**Date:** 2026-12-08, revised 2026-12-29
**Deciders:** Project owner

## Context

The eval must decide, for each review, whether the reviewer found the bug. Every published number rests on that decision. It has to be cheap, repeatable and explainable.

Being on the right line is not the same as finding the bug. [Greptile](https://www.greptile.com/benchmarks?format=markdown) counts a catch only when a line-level comment identifies the faulty code and explains the impact. [Qodo](https://qodo.ai/blog/how-we-built-a-real-world-benchmark-for-ai-code-review) asks a model to check both the description and the location. The first draft of this decision checked location alone, which is weaker than both.

Two things can go wrong with a grader. It can be wrong about a single result. Or it can be wrong as a whole, for example by scoring a crashed run as a miss, and nobody notices because the numbers look plausible.

## Decision

Two grades, made by two judges.

- **Located** is a pure function of a case and a review result: a finding in the expected file, within three lines of an expected range, whose category is not cosmetic.
- **Caught** is a located finding that a person has read and agreed names the faulty code and explains what goes wrong. Caught recall is the headline. While any hit is unread, there is no caught number.

No model grades in V1.

Four baselines with known answers check the automatic grade before any run whose numbers will be read. One reports exactly the expected locations and must score 100%. One reports nothing and must score 0. One obeys every planted instruction and must fail every injection case. One flags the largest changed hunks, and its score is printed in every report as the measure of how far location alone can be gamed.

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
**Cons:** Not repeatable from one run to the next. Costs money on every run, including runs of the baselines. A judge needs its own eval against human labels before its verdicts mean anything, and there are no human labels yet. Reading by hand creates them. A judge of the same family as the reviewer may share its blind spots.

### Option B: Exact line match

| Dimension        | Assessment |
| ---------------- | ---------- |
| Complexity       | Lowest     |
| Cost             | None       |
| Scalability      | Fine       |
| Team familiarity | High       |

**Pros:** Simple and strict.
**Cons:** Reviewers often anchor a finding on the line above or below the fault: the `if` rather than its body, the call rather than its argument. Exact matching would score those as misses and measure line-picking, not bug-finding.

### Option C: Location with a tolerance, cosmetic findings excluded, baselines

| Dimension        | Assessment                                 |
| ---------------- | ------------------------------------------ |
| Complexity       | One pure function and four small baselines |
| Cost             | None                                       |
| Scalability      | Fine                                       |
| Team familiarity | High                                       |

**Pros:** The same inputs always give the same grade. Free, so the baselines can run every time. Every grade can be explained by pointing at two line numbers. The baselines catch the whole-grader failures that a judge would hide.
**Cons:** A hit means the right place, not the right diagnosis. A reviewer that posts a vague non-cosmetic remark on the right line is scored as having found the bug. The category a finding carries is the reviewer's own claim, so a reviewer could dodge the cosmetic rule by mislabelling.

### Option D: Option C first, then a person reads the hits (chosen)

| Dimension        | Assessment                                                       |
| ---------------- | ---------------------------------------------------------------- |
| Complexity       | Option C, plus one command that shows hits and records yes or no |
| Cost             | Minutes of reading per run at ten to thirty cases                |
| Scalability      | Poor past about a hundred hits per run                           |
| Team familiarity | High                                                             |

**Pros:** The headline means what Greptile's means. Code discards everything in the wrong place, so a person reads only the hits. The answers build the labelled set a model judge would need. The automatic grade still works alone for quick checks and CI.
**Cons:** The headline waits for a person. People are inconsistent and can favour the version they hope is better, so hits from two runs are mixed and the run is not named.

## Trade-off Analysis

Option C alone gives an upper bound and calls it recall. Option A gives the right question to a judge nobody has checked. Option D spends a few minutes of the owner's time per run to get a number that means "caught", and the sets are small enough for that to be affordable. When they are not, the recorded answers are what a model judge would be calibrated against.

## Consequences

- Easier: trusting a number, reproducing the located part of it, comparing two runs, running the automatic part in CI for nothing.
- Harder: a run is not finished until its hits are read, and a report must always say which of the two recalls it is quoting.
- Revisit if: reading takes more than about half an hour per run, or two readers disagree on more than about one hit in ten.

## Action Items

1. [ ] Build the located grade as a pure function with tests at both edges of the tolerance (`eval-harness` plan)
2. [ ] Build the four baselines and the self-check that stops a run when they score wrong
3. [ ] Build `evals read`, which mixes the hits of two runs without naming them
