# @bugbunny/pipeline

The `review-pipeline` module: everything between "here are two refs" and "here is a verdict", with no model in it.

Given a repository and two refs it works out what changed, decides how hard to look, runs deterministic checks and whatever finder and verifier stages are plugged in, passes what they propose through the noise gate, and renders one verdict with a trace that explains every decision. The spec is [`spec/SPEC-review-pipeline.md`](../../spec/SPEC-review-pipeline.md).

## Use it

From the command line:

```bash
node packages/pipeline/src/cli.ts review --repo . --base main --head HEAD
```

From code:

```ts
import { review } from "@bugbunny/pipeline";

const result = await review(
  { repoPath: ".", base: "main", head: "HEAD", outDir: ".bugbunny" },
  { finders: [myFinder], verifier: myVerifier },
);
```

With no stages supplied it runs the rule-based triage and the secret scan. Stub stages for tests are exported from `@bugbunny/pipeline/testing`.

## What is where

| Directory  | What it does                                                                     |
| ---------- | -------------------------------------------------------------------------------- |
| `git/`     | The only place git is run: read-only subcommands, a scrubbed environment         |
| `diff/`    | Two commits to a change set: files, hunks, exclusions, risk tags, the size limit |
| `runtime/` | Read-only access to the repository at a pinned commit: read, list, glob, grep    |
| `triage/`  | Skip, standard or deep, from file paths alone                                    |
| `checks/`  | The secret scan                                                                  |
| `gate/`    | Validation and the seven steps that decide what is posted                        |
| `render/`  | The sanitiser and the verdict                                                    |
| `output/`  | The four files a run leaves behind                                               |
| `trace/`   | The JSON-lines record of every decision                                          |
| `testing/` | Fixture repositories built with real git, stub stages, hostile text              |

## Where each success criterion is tested

Every success criterion in the spec, and a test that proves it. File paths are relative to `src/`. `criteria.test.ts` fails if a row names a test that is not there, or if a criterion has no row.

| #   | Criterion                                         | File                                   | Test                                                                                       |
| --- | ------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1   | Change set from the merge base                    | `diff/compute.test.ts`                 | reports a modified file with the head-side line number of the change                       |
| 1   |                                                   | `review.test.ts`                       | counts the files changed between the merge base and the head                               |
| 2   | Exclusions, listed with the reason                | `diff/exclusions.test.ts`              | excludes the lockfile %s                                                                   |
| 2   |                                                   | `review.test.ts`                       | lists excluded files in the report with the reason, and does not count them as reviewed    |
| 3   | Risk tags from path rules                         | `diff/risk.test.ts`                    | tags %s as %j                                                                              |
| 3   |                                                   | `diff/compute.test.ts`                 | tags a reviewable file with its risks and gives an excluded file none                      |
| 4   | Size limit, risk order, partial run               | `diff/limit.test.ts`                   | keeps high-risk files first when there are too many files                                  |
| 4   |                                                   | `review.test.ts`                       | marks the run partial and names the files left out when the change is over the limit       |
| 5   | Bad refs rejected before git runs                 | `git/refs.test.ts`                     | rejects a ref that begins with a dash before running git at all                            |
| 5   |                                                   | `review.test.ts`                       | fails without throwing, and never says all clear, when a ref %s                            |
| 6   | Content as committed                              | `runtime/git-runtime.test.ts`          | returns the committed content, not what is in the working tree                             |
| 7   | Unsafe paths refused                              | `runtime/path.test.ts`                 | refuses %s                                                                                 |
| 8   | Symlinks not followed, submodules unreadable      | `runtime/git-runtime.test.ts`          | returns a symlink as its link text and never follows it                                    |
| 8   |                                                   | `runtime/git-runtime.test.ts`          | reports a submodule as unreadable                                                          |
| 9   | Truncation is flagged                             | `runtime/git-runtime.test.ts`          | cuts a large file at a line boundary and says it was cut                                   |
| 9   |                                                   | `runtime/git-runtime.test.ts`          | cuts the hits at the limit and says so                                                     |
| 9   |                                                   | `runtime/git-runtime.test.ts`          | cuts the result at the limit and says it was cut                                           |
| 10  | Exactly four runtime methods                      | `runtime/git-runtime.test.ts`          | exposes exactly four methods, all of which read                                            |
| 11  | Repository configuration runs nothing             | `git/exec.test.ts`                     | runs none of the programs that repository configuration names                              |
| 12  | Skip: checks run, no finder or verifier           | `review.test.ts`                       | skips a change that is only documentation: the checks run, no finder or verifier does      |
| 12  |                                                   | `review.test.ts`                       | does not call a change skipped when a check found something in it                          |
| 13  | Depth from risk                                   | `triage/rules.test.ts`                 | gives a change on a high-risk path a deep review, and says which                           |
| 13  |                                                   | `review.test.ts`                       | records %s as needing a %s review                                                          |
| 14  | Malformed candidates dropped and counted          | `gate/validate.test.ts`                | drops a candidate that fails the contract, says why, and keeps the rest                    |
| 15  | A failing finder does not fail the run            | `run-stages.test.ts`                   | keeps going when a finder throws, and records what happened                                |
| 15  |                                                   | `run-stages.test.ts`                   | stops waiting for a finder that passes its deadline, and tells it to stop                  |
| 15  |                                                   | `review.test.ts`                       | keeps the findings of the finders that worked when another throws                          |
| 16  | Stop signal                                       | `run-stages.test.ts`                   | starts nothing new once the run has been stopped, and keeps what it has                    |
| 16  |                                                   | `review.test.ts`                       | starts no stage when the run was stopped, and reports the run as partial                   |
| 17  | Key formats recognised                            | `checks/secret-scan.test.ts`           | recognises %s                                                                              |
| 18  | Only added lines; placeholders ignored            | `checks/secret-scan.test.ts`           | says nothing about a key on a line that was removed or left as it was                      |
| 18  |                                                   | `checks/secret-scan.test.ts`           | stays quiet about %s                                                                       |
| 19  | A key is never shown whole                        | `checks/secret-scan.test.ts`           | never returns the whole of %s                                                              |
| 19  |                                                   | `checks/secret-scan.test.ts`           | turns an added key into one masked blocker, with no stage supplied                         |
| 20  | Fixed gate order, every drop explained            | `gate/run-gate.test.ts`                | is validation followed by the seven steps the contract lists                               |
| 20  |                                                   | `gate/run-gate.test.ts`                | accounts for every candidate: posted, or stopped at one step with a reason                 |
| 21  | Citations that do not exist are dropped           | `gate/location.test.ts`                | drops a candidate citing a file that does not exist                                        |
| 22  | A refuted candidate is never posted               | `gate/verification.test.ts`            | drops a refuted candidate, with the verifier's reason, when %s                             |
| 22  |                                                   | `review.test.ts`                       | posts what the verifier confirmed and holds back what it did not                           |
| 23  | Unconfirmed held back; checks exempt              | `gate/verification.test.ts`            | holds back a finder's candidate that no verifier looked at                                 |
| 23  |                                                   | `gate/verification.test.ts`            | never asks a deterministic check for a verdict                                             |
| 24  | Duplicates merged                                 | `gate/merge.test.ts`                   | merges two candidates with the same fingerprint into one finding                           |
| 24  |                                                   | `gate/merge.test.ts`                   | merges candidates of one category whose lines overlap, even when their text differs        |
| 25  | Suppression, except critical areas                | `gate/suppression.test.ts`             | drops a finding whose fingerprint was dismissed before                                     |
| 25  |                                                   | `gate/suppression.test.ts`             | never suppresses a finding in a critical area, however it is listed                        |
| 26  | At most five, by severity then confidence         | `gate/suppression.test.ts`             | keeps the most severe, then the most confident, up to the cap                              |
| 26  |                                                   | `review.test.ts`                       | posts at most five findings and counts the rest as held back                               |
| 27  | No verified blocker without evidence              | `../../shared/src/finding.test.ts`     | rejects a verified blocker that carries no evidence                                        |
| 28  | Verdict contents                                  | `render/verdict.test.ts`               | shows each finding with where it is, what is wrong and how it was checked                  |
| 29  | All clear only for a complete, clean run          | `render/verdict.test.ts`               | says all clear for a complete run with nothing to report                                   |
| 29  |                                                   | `render/verdict.test.ts`               | never says all clear for a partial run, even one with no findings                          |
| 30  | Untrusted text made safe                          | `render/sanitise.test.ts`              | stops %j from notifying anyone                                                             |
| 30  |                                                   | `render/sanitise.test.ts`              | makes %j inert                                                                             |
| 30  |                                                   | `render/sanitise.test.ts`              | removes an image, keeping its description                                                  |
| 30  |                                                   | `render/sanitise.test.ts`              | turns a link to an unknown host into text                                                  |
| 30  |                                                   | `render/sanitise.test.ts`              | closes a fence that was left open                                                          |
| 30  |                                                   | `render/sanitise.fuzz.test.ts`         | leaves nothing live in a block (seed %i)                                                   |
| 31  | Under 20,000 characters; cuts are marked          | `render/verdict.test.ts`               | stays under the limit however many findings there are, and says what it left out           |
| 31  |                                                   | `render/sanitise.test.ts`              | cuts text over its limit and says so                                                       |
| 32  | Output files validate                             | `output/write.test.ts`                 | writes the four files, each of which reads back against its schema                         |
| 32  |                                                   | `review.test.ts`                       | writes the four files, and each matches what the run returned                              |
| 33  | One trace line per event                          | `review.test.ts`                       | records every candidate, ruling and gate decision in the trace, in the order they happened |
| 34  | The trace alone explains each candidate           | `trace/explain.test.ts`                | says why one candidate was posted and why each of the others was not                       |
| 34  |                                                   | `trace/explain.test.ts`                | gives every candidate exactly one final answer, each with a reason                         |
| 35  | The command prints and writes                     | `cli.test.ts`                          | prints the verdict, writes the four files and exits 0 for a clean change                   |
| 36  | Exit codes                                        | `cli.test.ts`                          | is right for %s                                                                            |
| 36  |                                                   | `cli.test.ts`                          | exits 2 when the run fails                                                                 |
| 37  | --json prints only the result                     | `cli.test.ts`                          | prints only the result as JSON with --json                                                 |
| 38  | CI runs lint, types, tests and the coverage floor | `../../../.github/workflows/ci.yml`    | pnpm test:coverage                                                                         |
| 38  |                                                   | `../../../vitest.config.ts`            | thresholds                                                                                 |
| 39  | 150 files in under five seconds                   | `bench.test.ts`                        | processes a 150-file change with stub stages in under five seconds                         |
| 40  | Pre-existing findings held back                   | `gate/pre-existing.test.ts`            | holds back a candidate far from the change, and says so                                    |
| 41  | A stated cause on a touched line rescues          | `gate/pre-existing.test.ts`            | keeps a candidate on untouched code that names a touched line as its cause                 |
| 41  |                                                   | `gate/pre-existing.test.ts`            | is not rescued by a stated cause on %s                                                     |
| 42  | Machine-readable result line                      | `render/verdict.test.ts`               | always ends with the result line                                                           |
| 42  |                                                   | `../../shared/src/result-line.test.ts` | reads only the last line, so a line planted earlier in the text is ignored                 |
| 43  | Verifier asked only about survivors               | `review.test.ts`                       | only asks the verifier about finder candidates that are still in the running               |
| 43  |                                                   | `gate/run-gate.test.ts`                | hands the verifier only candidates that passed the intake checks                           |
