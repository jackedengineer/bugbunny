# Claude Ship: what to take, by module

Anthropic launched Claude Ship on 23 November 2026: Code Review, PR Steward, Claude Approvals and the `/ship` command. The full cited teardown is in [`claude-ship-teardown.md`](claude-ship-teardown.md). This page is the working list drawn from it.

**Status of everything here: input, not decision.** Each item is read when its module's spec is written and adopted or rejected there. Items for `review-pipeline`, which is being built now, are parked in that spec's Deferred list until the owner decides.

How to read the evidence: "docs" means Anthropic's documentation describes the mechanism. "Anthropic's claim" means a number from Anthropic's own pull requests that nobody else has checked. The product was two days old when this was written, and no first-hand account of PR Steward or Claude Approvals in use existed.

## Adopt

### `review-pipeline` (in progress)

| Idea                                                                                                                             | Why                                                                                                                  | Evidence                                                                                                 | Status                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A "pre-existing" class.** A finding on a line the change did not add is held back by default and counted.                      | Stops the reviewer re-reporting old code on every pull request. The change set already knows which lines were added. | Docs. Anthropic's claim: about 59% of what its reviewer kept flagging was code that predated the change. | Parked. Adds a gate step, so it changes a contract. Cheapest to add before the gate is built (Phase 3).                                          |
| **A machine-readable result line** at the end of the verdict.                                                                    | Lets a script or another agent gate on the result without parsing prose.                                             | Docs.                                                                                                    | Parked. Small addition to the renderer (Task 20).                                                                                                |
| **Drop cleanup-only findings by default** (style, formatting, anything CI already enforces).                                     | The commonest complaint about LLM reviewers is a fixed quota of nits.                                                | Anthropic's internal practice; its example `REVIEW.md`.                                                  | Parked. Needs a default list of category areas in the gate configuration.                                                                        |
| **Finding format:** the problem, what triggers it, the fix, then a collapsed note on how it was verified.                        | Makes the evidence rule visible in every finding.                                                                    | Docs. No data on its effect.                                                                             | Within the approved spec; apply in Task 20.                                                                                                      |
| **Config file trust rules,** when a config file is designed: read from the base side only, size limits, included text sanitised. | The most mature part of Claude Ship.                                                                                 | Docs.                                                                                                    | Already deferred. Note: Anthropic reads nothing without branch protection, which solo repositories rarely have, so the trust anchor must differ. |

### `model-layer`

- **Estimate the cost before a run starts,** and skip or downgrade when the remaining budget is less than the estimate. This is what makes a spend cap hard. Claude Ship's caps can be overshot (docs).
- **A second model family in the first version,** with the verifier defaulting to the other family when two keys exist. The loudest objection to Claude Ship is "Claude reading Claude". A Claude-only reviewer of Claude-written code has the same problem at a lower price. This changes the blueprint, which planned a second provider later.
- **Budget by depth:** quick, standard, deep.

### `eval-harness`

- **A harmful-change grader:** count findings that would have led someone to make the code worse.
- **Known-clean cases** beside recall cases. Already planned as the silence set.
- **Address rate from later commits and resolved threads,** not emoji reactions, as the live quality metric.
- **Measure a second verifier before adopting one.** Anthropic's internal reviewer verifies by a vote among agents. With the customer's key, each extra verifier is extra spend.

### `review-agents`

- **A quick depth** below standard and deep, for trivial changes.
- **Report the class of bug once,** not each instance, so the author fixes them together.
- **The verifier states its method,** which the renderer shows.
- **Finders do not report what CI enforces:** lint, formatting, type errors.

### `hosted-reviewer`

- **Re-review convergence:** skip a push that leaves the diff unchanged, review only what changed, never repeat a posted finding, show the withheld count. Anthropic's claim: pull requests needing five or more rounds fell from 8.9% to 1.5%.
- **A round cap:** after three rounds, ask the author to step back. Anthropic's internal practice only.
- **Controls that need no dashboard:** commands only from a new top-level comment by someone with write access; bots cannot start a review; stop and pause commands; an opt-out marker in the pull request description; one comment edited in place; forks not reviewed automatically.
- **Say why nothing ran:** a visible notice when a review is skipped, with the reason.
- **Credentials outside the sandbox.** Confirms the model proxy design.

### `qa-runner`

- **Run base-side flows for the binding verdict.** Flows live in the repository, so a pull request could weaken its own test. Edits to flow files on the head side are reported as needing a person. An inference from Claude Ship's rule that a policy applies from the default branch only.
- **Test-account credentials the browser can use and the model cannot see.**

### `review-qa-loop`

- **Observe first:** the pass or block verdict ships non-blocking by default and shows what it would have decided, until the customer opts in.
- **Fail closed:** when the preview cannot be reached the verdict reads "no runtime evidence", never pass.
- **Bind to a revision:** every verdict names the head commit and the deployment it tested.

## Do not copy

| Claude Ship choice                                                                       | What review-qa does instead                                                |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| A token meter with no typical price; observe mode is billed; caps can be overshot        | Flat price, the customer's own key, a cap checked before each run          |
| Models chosen by the vendor that wrote the code                                          | The customer's key, and a different model family for the verifier          |
| A GitHub App with fifteen permissions, including write to code and workflows             | Read code, write checks and comments, nothing else                         |
| Guardrails that are text matching plus model judgment, which Anthropic says "can pass"   | Enforcement by capability: a runtime with no write, exec or network method |
| An LLM as approver                                                                       | The verdict is a check run, never an approving review                      |
| An unattended fixer that pushes commits, with no documented attempt limit                | Fix prompts handed to the customer's own agent                             |
| A policy language with up to 512 rules, where a rule can trigger billing                 | Defaults first; a config file never changes what is billed                 |
| Local and hosted reviewers that read different instructions; a secret check by file name | One pipeline behind a runtime adapter; a content-based secret scan         |
| Verification that only reads code                                                        | The QA agent runs the app                                                  |

## Still deferred, with what the launch adds

- **Automatic approval stays out.** It is the most contested part of the launch, Anthropic's own internal process does not let an agent fill a human reviewer's slot, and no error rate exists.
- **Automatic fixing stays deferred.** PR Steward and `/ship` already act on other bots' findings, so review-qa can be the independent finder whose comments any fixer reads. That interoperability is untested.

## Positioning

- **From "cheaper, quieter reviewer" to "independent check that runs the app".** No part of Claude Ship builds or runs the application.
- **The runtime gap separates review-qa from Anthropic, not from CodeRabbit Verify or Greptile TREX,** and Anthropic's separate `/verify` skill could close it.
- **The strongest threat is `/ship` itself:** a solo developer gets it inside a subscription they already pay for.
- **Who Claude Ship's hosted agents leave out:** Pro and Max individuals, anyone not on GitHub, and organisations on Zero Data Retention. The first group is review-qa's market.
- **Price claim to make:** "a bill you can predict", not "x times cheaper". No one has published a Claude Ship invoice.
