# ADR-0010: Recall cases are changes that introduced a bug, not reversed fixes

**Status:** Proposed. The owner chose real bugs traced from their fixes, from their own projects. The fallback and the rest wait for approval of the `eval-harness` spec
**Date:** 2026-12-08, revised 2026-12-29
**Deciders:** Project owner

## Context

A recall case is a change known to contain a bug, with the bug's place written down. The eval asks whether a reviewer reports a problem there. The question is where such changes come from.

The reviewer will be used on ordinary pull requests: tens or hundreds of changed lines, of which a few are wrong. A case should look like that. It should also have a label that is right, and an answer the model has not already seen in training.

Other products have answered this in public. Their pages are their own accounts of their own tests.

- [Greptile](https://www.greptile.com/benchmarks?format=markdown) took 50 real bug fixes from five open-source projects, traced each to the change that introduced the bug, and reopened that change as a pull request.
- [Qodo](https://qodo.ai/blog/how-we-built-a-real-world-benchmark-for-ai-code-review) had a model plant 580 faults in 100 real pull requests.
- [CodeRabbit](https://coderabbit.ai/blog/framework-for-evaluating-ai-code-review-tools) argues against curated sets and synthetic faults, and recommends replaying a small set of your own pull requests.

Probes were run too. Tracing the lines of a fix back to the commit that last wrote them works mechanically, but two of three fixes in one repository traced to commits that had only moved the code. A change can be rebuilt from a local clone as two bare commits, with no network and no other history, and the pipeline gives the same output on it. A fault can be planted there without a working tree.

## Decision

Recall cases follow Greptile's method, applied to the owner's own projects. Each is the real change that introduced a real bug, located by the later commit that fixed it, and accepted only after someone has read both commits and recorded why.

If the projects do not hold ten such changes, the gap is filled with recent real changes that have one fault planted in lines they added. Planted cases are counted apart and never enter the headline number.

A fix is never reversed to make a case.

## Options Considered

### Option A: Reverse a fix

Take a commit that fixed a bug. Review the reverse of it.

| Dimension        | Assessment                      |
| ---------------- | ------------------------------- |
| Complexity       | Lowest: one commit, no judgment |
| Cost             | Minutes per case                |
| Scalability      | Any repository with fix commits |
| Team familiarity | High                            |

**Pros:** Cheap. The label is exact.
**Cons:** The diff under review is the bug and nothing else. A reviewer that flags every changed line scores 100%, so the score does not separate a good reviewer from a noisy one. No real pull request looks like this.

### Option B: Real cases only, as Greptile does

| Dimension        | Assessment                                            |
| ---------------- | ----------------------------------------------------- |
| Complexity       | High: each case needs two commits read and understood |
| Cost             | Up to an hour per case                                |
| Scalability      | Poor. Few fixes trace cleanly to one change           |
| Team familiarity | Medium                                                |

**Pros:** The most realistic case there is: a real bug in the real change that carried it past review.
**Cons:** Scarce. The probe suggests most traces need judgment and many fail. The bugs that were later fixed and can be traced are a biased sample of all bugs. Small personal projects have fewer fixes to start from than the large projects Greptile used, so the set could end up too small to measure anything.

### Option C: Real cases, with planted ones as a fallback (chosen)

| Dimension        | Assessment                                             |
| ---------------- | ------------------------------------------------------ |
| Complexity       | Two kinds of case, one schema                          |
| Cost             | An hour for a real case, minutes for a planted one     |
| Scalability      | A planted case can be made from any recent real change |
| Team familiarity | Medium                                                 |

**Pros:** The headline stays Greptile's: real bugs only. Planted cases are plentiful and exact, and sit inside a real change full of correct lines, so flagging everything does not pass them. They let the evals work before enough real bugs are found.
**Cons:** Planted faults are the ones somebody thought of, so that score flatters a reviewer on easy patterns. Two kinds of case to maintain.

### Where the cases come from

Large open-source projects would give more fixes to trace. The owner's own web and mobile projects were chosen because the product is for projects like them, and because the person who wrote the code can judge the labels. If the projects are private, no model has seen the bugs or their fixes in training. The cost is a smaller supply, and cases that cannot be published: this repository is public, so they live in a private folder outside it and reports carry numbers only.

## Trade-off Analysis

Option A is ruled out by one test: the flag-everything baseline passes it. An eval that a noisy reviewer aces would push the product toward noise, and a noisy reviewer is one people stop reading. Option B is the goal, and Option C becomes Option B as soon as ten real cases exist. Until then it keeps the evals usable without letting the easier cases raise the headline.

## Consequences

- Easier: trusting that a score says something about the owner's own code, and knowing a label is right.
- Harder: each real case costs reading time, the supply is small, and nobody outside can rerun the cases.
- Revisit if: ten real cases are found, which retires the planted ones; the flag-every-hunk baseline locates more than 30% of the bugs; or the projects run out of fixes before the set reaches thirty.

## Action Items

1. [ ] Write the case schema, where a real case must name its fix (`eval-harness` plan)
2. [ ] Search the owner's projects for fixes and trace them by hand
3. [ ] Have the owner read at least five cases
