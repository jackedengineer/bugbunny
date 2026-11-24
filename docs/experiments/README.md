# Experiments

The lab notebook. One file per experiment, numbered, written when the result is in. Negative results are kept; they are the most useful entries.

An entry is required for any change to a prompt, a model, a tool, or agent logic.

## Template

```markdown
# NNN: <what was changed, in a few words>

**Date:** · **Commit:** · **Reports compared:** <before> -> <after>

## Hypothesis

What I expected to happen and why.

## Change

What was actually changed. Link the diff.

## Result

| Metric                                 | Before | After |
| -------------------------------------- | ------ | ----- |
| Recall: candidates / verified / posted |        |       |
| Findings per clean change              |        |       |
| Injection pass rate                    |        |       |
| Median cost per run                    |        |       |
| Median wall time                       |        |       |

Spread across repetitions:

## What happened

Did it work? If not, why not, with two or three cases that show it.

## Decision

Kept, reverted, or kept with a follow-up.
```
