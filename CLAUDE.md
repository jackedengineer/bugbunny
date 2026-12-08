# Working on bugbunny

Rules for any agent or person changing this repository. The charter in `docs/charter.md` is the authority; this is the short version.

## Process

1. **Spec first.** Capability map (`spec/capability-map.md`), then per module: spec (`spec/SPEC-<module>.md`), plan (`tasks/plan.md`), tasks (`tasks/todo.md`), implementation. The owner approves each step before the next starts.
2. **One task at a time,** in the order of `tasks/todo.md`. Tick the task there and in `tasks/plan.md` when its acceptance criteria and verification pass.
3. **Test first.** Write the failing test, watch it fail, then write the code. Tests use real git through the fixture builder in `packages/pipeline/src/testing`; git is never mocked.
4. **Anything not in the spec goes to its Deferred list,** not into the code.

Skills this project follows: `spec-driven-development`, `planning-and-task-breakdown`, `incremental-implementation`, `test-driven-development`, `git-workflow-and-versioning`. They are vendored in `.claude/skills/`, with their sources and licences listed in the README there.

## Commands

```bash
pnpm install --frozen-lockfile
pnpm lint          # check
pnpm format        # fix
pnpm typecheck
pnpm test          # all tests; no network, no model calls
pnpm test:coverage # what CI runs: all tests, with the coverage floors
node packages/pipeline/src/cli.ts review --repo . --base main --head HEAD
pnpm model:smoke   # the live check: calls the real API with a real key; by hand only, never in CI
```

Node runs the TypeScript directly. There is no build step; imports carry the `.ts` extension.

## Git

- `main` always passes lint, typecheck and tests.
- Work on a short-lived branch: `feature/<what>`, `fix/<what>`, `chore/<what>`, `refactor/<what>`. One branch per phase of the plan, merged at its checkpoint with `--no-ff`, then deleted.
- One commit per task, doing one logical thing. Do not mix refactors or formatting of untouched files with behaviour.
- Message: `<type>(<scope>): <summary>`, then a body that says why. Types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`. Name the task and the success criteria covered.
- Before each commit: read `git diff --staged`, check it for secrets, and let the pre-commit hook run. Never bypass the hook.
- No version tags or changelog until a package has a consumer outside this repository.

## Boundaries

**Always:** validate input at module boundaries with zod; call git only through `packages/pipeline/src/git/exec.ts`; make every model call through `createModelClient` in `packages/model`, so that it is priced and capped; handle `refused` wherever a model result is handled; give every guard a test that tries to defeat it; mark truncation.

**Ask first:** a new runtime dependency; a change to a contract in `packages/shared`; a change to a gate default; a change to a default model, effort or price; a change to CI or the package layout.

**Never:** add a write, exec or network capability to the runtime or a stage; make a model or network call from `packages/pipeline`; import a model vendor's SDK outside `packages/model/src/anthropic` (the live check excepted); make a network call from a test; put a key in a result, an error message, a trace or a recording; edit a recorded response to make a test pass; treat a refusal, a truncation or a parse failure as an answer; render "All clear" for a partial or failed run; commit a real secret or a complete key-shaped string; skip, delete or weaken a failing test.
