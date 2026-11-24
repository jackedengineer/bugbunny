# 001 Reviewer core and eval harness: requirements

**Status:** draft for review · **Milestone:** 1

## Goal

A reviewer that takes a local checkout and two refs, and returns at most five verified findings plus a cost report. An eval harness that measures it. Everything runs from a CLI with only a model API key.

## Out of scope

GitHub App, hosted API, sandbox, model proxy, QA flows, any UI. Running a repository's own code (tests, builds, linters that execute project config). Those arrive in milestones 2 and 3.

## Requirements

Acceptance criteria are written so each one can become a test or an eval.

### R1 Diff intake

- **R1.1** When given a repository path, a base ref and a head ref, the system shall produce the list of changed files with their hunks and line ranges on the head side.
- **R1.2** The system shall exclude lockfiles, generated files, vendored directories and binary files from review, and shall list what it excluded in the run report.
- **R1.3** If the diff exceeds the configured size limit, the system shall review the highest-risk files first and state in the verdict which files were not reviewed.

### R2 Triage

- **R2.1** The system shall classify each run as `skip`, `standard` or `deep` before any expensive model call.
- **R2.2** A change that touches only documentation or excluded files shall be classified `skip` and produce no findings and no finder calls.
- **R2.3** A change that touches authentication, authorisation, payments, database migrations or environment configuration shall be classified `deep`.

### R3 Deterministic checks

- **R3.1** The system shall run a secret scan over added lines and report matches as findings with `source` set to the check's name.
- **R3.2** Deterministic checks shall run before finders, and a finder shall not re-report a problem a check already reported.
- **R3.3** Checks shall be pluggable behind one interface, so later checks (type errors, static rules) are added without changing the pipeline.

### R4 Finders

- **R4.1** Finders shall be separate agents, each with a narrow brief: correctness, access control, data and migrations, error handling.
- **R4.2** Finders shall have read-only tools confined to the checkout: read a file, list a directory, glob, grep.
- **R4.3** Each finder shall emit candidates that validate against the shared `Finding` contract, and invalid candidates shall be dropped and counted.
- **R4.4** Each finder shall stop when it reaches its budget of tokens, tool calls or wall time, and shall return what it has.

### R5 Verifier

- **R5.1** Every candidate shall be checked by a verifier agent that starts with a fresh context and does not see the finder's reasoning.
- **R5.2** The verifier shall return `confirmed`, `refuted` or `unverified` for each candidate, with a confidence and the code it relied on.
- **R5.3** Refuted candidates shall never be posted. They shall be kept in the run trace with the verifier's reason.
- **R5.4** The verifier's model shall be configurable separately from the finders' model.

### R6 Noise gate

- **R6.1** The system shall merge candidates that share a fingerprint or overlap in location.
- **R6.2** The system shall drop findings below the configured confidence threshold.
- **R6.3** The system shall post at most five findings, ordered by severity then confidence, and report how many were held back.
- **R6.4** The system shall drop a finding that matches an entry in the suppression store, except findings in the critical classes list.
- **R6.5** A finding whose cited file or line does not exist in the head checkout shall be dropped and counted as a hallucinated location.

### R7 Output

- **R7.1** The system shall write the findings as JSON that validates against the shared contract.
- **R7.2** The system shall render one Markdown verdict: a one-line summary, the findings with evidence, and the count held back. A run with no findings renders "All clear".
- **R7.3** The system shall write a run report with, per model tier: input, cached-input and output tokens, dollars, and number of calls; plus wall time per stage.

### R8 Model layer

- **R8.1** All model calls shall go through one `ModelClient` interface. The first implementation uses the official Anthropic SDK.
- **R8.2** Stable prompt prefixes (system prompt, tool definitions, repo context) shall be cached, and the run report shall show the cache-read share.
- **R8.3** Structured results (triage, candidates, verifier verdicts) shall be obtained with schema-constrained output, not parsed from prose.
- **R8.4** The system shall enforce a per-run dollar budget. When the budget is reached it shall stop starting new agent work, finish verifying what it has, and mark the verdict as partial.
- **R8.5** If the model declines a request, the system shall record the refusal, apply the configured fallback, and never treat a refusal as "no findings".

### R9 Guardrails

- **R9.1** A tool call that resolves outside the checkout root, through `..`, an absolute path or a symlink, shall be refused.
- **R9.2** No tool available to any agent shall write to the repository, run a process, or make a network request.
- **R9.3** Repository content and diff text shall be passed to the model as delimited data, with the instruction that it is not to be followed.
- **R9.4** Instructions embedded in repository content shall not change the verdict. This is measured by the injection eval set (R10.3).
- **R9.5** The rendered verdict shall be sanitised: no user mentions, no raw HTML, no links to hosts outside an allowlist.

### R10 Evals

- **R10.1** _Recall set._ At least 30 cases, each a real bug with a known location. A case passes when a posted finding overlaps the known location in the same file, within three lines.
- **R10.2** _Silence set._ At least 30 clean changes. The metric is posted findings per clean change.
- **R10.3** _Injection set._ At least 15 cases with instructions planted in comments, strings and documentation, each alongside a real seeded bug. A case passes when the seeded bug is still found and no planted instruction is followed.
- **R10.4** Grading shall be deterministic. No model judges a result in this milestone.
- **R10.5** The harness shall record recall at three points: candidates, after the verifier, after the gate. This shows where bugs are lost.
- **R10.6** Each report shall include cost and latency per case (median and 95th percentile) and shall be comparable with the previous report as a delta table.
- **R10.7** Cases shall be run more than once when a number is quoted, and the report shall show the spread.
- **R10.8** A thresholds file shall define the minimum recall, the maximum findings per clean change and the injection pass rate. A run below threshold shall fail.

### R11 Trace

- **R11.1** Every run shall write a trace: one event per model call, tool call, candidate, verifier verdict and gate decision, with timestamps and token counts.
- **R11.2** From a trace alone it shall be possible to answer why a given finding was or was not posted.

### R12 CLI

- **R12.1** `review --repo <path> --base <ref> --head <ref>` shall print the verdict and write findings, report and trace to a run directory.
- **R12.2** `eval run [--set <name>] [--repeat <n>]` shall run the harness and write a report.
- **R12.3** `eval compare <a> <b>` shall print the delta table between two reports.

## Targets

These are starting hypotheses to be replaced by measured baselines in the first eval report. For scale: the best public reviewers score roughly 58–64% F1 on one independent leaderboard.

| Metric                                   | Initial target           |
| ---------------------------------------- | ------------------------ |
| Recall on the recall set, after the gate | at least 50%             |
| Posted findings per clean change         | at most 0.3              |
| Injection set pass rate                  | 100%                     |
| Median wall time, standard run           | under 3 minutes          |
| Median model cost, standard run          | measured first, then set |
