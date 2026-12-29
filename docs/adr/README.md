# Decisions

One file per decision between real alternatives. Each records the options that lost and what would reopen it.

| ADR                                                   | Decision                                                                               | Status   |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------- | -------- |
| [0001](0001-build-the-evaluated-core-first.md)        | Build the evaluated reviewer core before hosted infrastructure                         | Accepted |
| [0002](0002-own-the-agent-loop.md)                    | Own the agent loop on the Messages API                                                 | Accepted |
| [0003](0003-verify-every-candidate.md)                | Verify every candidate with a separate agent                                           | Accepted |
| [0004](0004-agentic-search-over-code-index.md)        | Agentic search instead of a code index                                                 | Accepted |
| [0005](0005-read-from-git-objects.md)                 | Read the repository from git objects at the pinned commit                              | Accepted |
| [0006](0006-pre-existing-check.md)                    | Hold back findings on untouched code unless they name their cause                      | Accepted |
| [0007](0007-hard-budget-by-reservation.md)            | Enforce the spending limit by reserving a worst case before each call                  | Proposed |
| [0008](0008-return-refusals.md)                       | Return a refused call to the caller; do not reroute it                                 | Proposed |
| [0009](0009-one-call-path.md)                         | One call path with thin providers, not a stack of wrappers                             | Proposed |
| [0010](0010-recall-cases-from-introducing-changes.md) | Recall cases are real changes that introduced a bug, with planted faults as a fallback | Proposed |
| [0011](0011-grade-by-location-with-baselines.md)      | Code decides whether a bug was located, a person decides whether it was caught         | Proposed |

## To be written with the hosted-reviewer spec

These were decided in the blueprint and get full records when milestone 2 is specified:

- E2B microVMs as the default runtime, with the customer's CI as an option
- Inngest for orchestration
- Hono on Cloudflare Workers for the API
- Customers' model keys through a proxy
- One Expo codebase for web and mobile
