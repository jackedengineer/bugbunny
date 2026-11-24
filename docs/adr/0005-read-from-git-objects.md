# ADR-0005: Read the repository from git objects at the pinned commit

**Status:** Accepted (owner approved with the review-pipeline spec, 2026-11-24)
**Date:** 2026-11-24
**Deciders:** Project owner

## Context

Agents and gate steps need to read files from the repository under review. The review is of a specific commit. The reader must be read-only, must not escape the repository, and must return the same bytes on every run so evals are repeatable.

## Decision

`GitRuntime` reads through git plumbing at the resolved head commit: file content from the object store, directory listings from the tree, search with `git grep` against the commit. It never opens a path in the working tree.

## Options Considered

### Option A: Read the working tree, guarded by `realpath`

| Dimension        | Assessment                        |
| ---------------- | --------------------------------- |
| Complexity       | Low to write, subtle to get right |
| Cost             | Fastest reads                     |
| Scalability      | Fine                              |
| Team familiarity | High                              |

**Pros:** Simple. Sees untracked files such as installed dependencies and build output.
**Cons:** Reads whatever is on disk, which may not be the commit under review. Symlinks and path races need a guard that must be correct on every call. A dirty tree changes results between runs.

### Option B: Read git objects at the pinned commit

| Dimension        | Assessment                                    |
| ---------------- | --------------------------------------------- |
| Complexity       | Medium: several git plumbing commands to wrap |
| Cost             | A process per read unless batched             |
| Scalability      | Fine at review sizes; `git grep` is fast      |
| Team familiarity | Medium                                        |

**Pros:** Exactly the commit under review, every time. A symlink is a blob holding a path, so it cannot be followed out of the repository. The base version of any file is one option away. No dependence on working tree state.
**Cons:** Untracked files are invisible. Every read goes through git. Path strings still need validating before they reach a command line.

## Trade-off Analysis

Repeatability and containment matter more here than read speed. Option B removes the symlink-escape class by construction, where Option A relies on a guard never having a bug. The cost is that agents cannot read installed dependency types, which milestone 1 does not need.

## Consequences

- Easier: repeatable evals, a simple security argument, reading the base side of a change.
- Harder: anything that needs files outside git; performance if an agent makes hundreds of reads.
- Revisit if: evals show agents failing for lack of dependency sources, or read latency becomes a measurable share of run time. A batched reader is the first step. The sandbox runtime in `hosted-reviewer` sits behind the same interface and may read a working tree it controls.

## Action Items

1. [x] Tasks 9 and 10 in `tasks/todo.md`.
2. [x] Measure read latency at checkpoint B.

## Measurements (checkpoint B, 2026-11-24)

Taken in the development container, on a fixture repository with 150 changed files of 20 lines each.

| Operation                                     | Time                                         |
| --------------------------------------------- | -------------------------------------------- |
| Read one file                                 | 6.7 ms median, 7.5 ms at the 95th percentile |
| Search the whole tree                         | 20 ms                                        |
| First glob (lists tracked paths, then cached) | 6 ms                                         |
| Compute the 150-file change set               | 566 ms median of five runs                   |

A read is two git processes: one to look the path up, one to read the blob. At about 7 ms each, an agent making 100 reads spends under a second on them, which is small next to model latency. Batching is not needed yet. The change set, at one diff per file, is well inside the 5-second target in the spec, so the single-patch fallback in the plan is not needed either.
