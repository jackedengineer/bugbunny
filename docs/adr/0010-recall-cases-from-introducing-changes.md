# ADR-0010: Recall cases are changes that introduced a bug, not reversed fixes

**Status:** Proposed (the author's recommendation in the `eval-harness` spec)
**Date:** 2026-12-08
**Deciders:** Project owner

## Context

A recall case is a change known to contain a bug, with the bug's place written down. The eval asks whether a reviewer reports a problem there. The question is where such changes come from.

The reviewer will be used on ordinary pull requests: tens or hundreds of changed lines, of which a few are wrong. A case should look like that. It should also have a label that is right, and an answer the model has not already seen in training.

Three probes were run before this was written. Tracing the lines of a fix back to the commit that last wrote them works mechanically, but two of three fixes in one repository traced to commits that had only moved the code. A repository fetched by commit id into a bare repository can be reviewed without a checkout. A patch can be committed into a bare repository without a working tree.

## Decision

Real recall cases come from two sources, and every report counts them separately:

- **Natural.** The change that introduced a real bug, located by the later commit that fixed it and accepted only after someone has read both commits and recorded why.
- **Seeded.** A recent real change with one fault planted, by a small patch, in lines that change added.

A fix is never reversed to make a case.

## Options Considered

### Option A: Reverse a fix

Take a commit that fixed a bug. Review the reverse of it.

| Dimension        | Assessment                             |
| ---------------- | -------------------------------------- |
| Complexity       | Lowest: one commit, no judgment        |
| Cost             | Minutes per case                       |
| Scalability      | Any repository with fix commits        |
| Team familiarity | High. Several public benchmarks use it |

**Pros:** Cheap. The label is exact.
**Cons:** The diff under review is the bug and nothing else. A reviewer that flags every changed line scores 100%, so the score does not separate a good reviewer from a noisy one. No real pull request looks like this. The fix is public and old enough to be in training data.

### Option B: Natural cases only

| Dimension        | Assessment                                            |
| ---------------- | ----------------------------------------------------- |
| Complexity       | High: each case needs two commits read and understood |
| Cost             | Up to an hour per case                                |
| Scalability      | Poor. Few fixes trace cleanly to one change           |
| Team familiarity | Medium                                                |

**Pros:** The most realistic case there is: a real bug in the real change that carried it past review.
**Cons:** Scarce. The probe suggests most traces need judgment and many fail. The bugs that were later fixed and can be traced are a biased sample of all bugs. Recent ones, after the models' cutoff, are scarcer still.

### Option C: Natural plus seeded (chosen)

| Dimension        | Assessment                                                     |
| ---------------- | -------------------------------------------------------------- |
| Complexity       | Two paths to a case, one schema                                |
| Cost             | An hour for a natural case, minutes for a seeded one           |
| Scalability      | Seeded cases can be made from any recent permissive repository |
| Team familiarity | Medium                                                         |

**Pros:** Seeded cases are plentiful, recent, exact, and sit inside a real change full of correct lines, so flagging everything does not pass them. Natural cases keep the set honest about what real bugs look like. Reporting the two apart shows whether a reviewer is good only at the planted kind.
**Cons:** Planted faults are the ones somebody thought of, so a seeded score flatters a reviewer on easy patterns. Two kinds of case to maintain. The patch for a seeded case copies a few lines from another project, which limits the sources to permissive licences.

## Trade-off Analysis

Option A is ruled out by one test: the flag-everything baseline passes it. An eval that a noisy reviewer aces would push the product toward noise, and a noisy reviewer is one people stop reading. Option B alone would give a set too small to see anything. Option C accepts the known weakness of seeded faults and makes it visible, by separate counts, in exchange for a set large and recent enough to measure with.

## Consequences

- Easier: growing the recall set, keeping it recent, and knowing a label is right.
- Harder: each natural case costs reading time, and the set has two populations to report.
- Revisit if: the flag-every-hunk baseline scores above 30% on the seeded cases, natural and seeded recall disagree by more than the noise, or a public benchmark with a suitable licence turns out to fit.

## Action Items

1. [ ] Write the case schema with `provenance.origin` and the seeded patch (`eval-harness` plan)
2. [ ] Build the candidate finder that traces a fix to the change before it, as a suggestion only
3. [ ] Curate the first cases and have the owner read a sample
