import { type StageReport, UsageRecord } from "@bugbunny/shared";
import type { StageOutput } from "./gate/validate.ts";
import type { Check, Finder, StageContext } from "./stages.ts";

export interface StageRunDeps {
  now: () => Date;
  /** How long one stage may run before the pipeline stops waiting for it. */
  stageTimeoutMs: number;
}

export interface StageRun {
  /** What the stages that finished returned, checks first, in the order given. */
  outputs: StageOutput[];
  /** One entry per stage, including those that failed or never started. */
  reports: StageReport[];
  usage: UsageRecord[];
  /** Why the run is incomplete. Empty when every stage finished. */
  failures: string[];
}

const MAX_ERROR_CHARS = 500;

/** Keeps a stage's error readable in a report: a model error can carry a whole response body. */
export function errorText(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)) || "no error message";
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}… [truncated]` : text;
}

type Outcome =
  | { kind: "returned"; value: unknown }
  | { kind: "threw"; error: unknown }
  | { kind: "timeout" }
  | { kind: "stopped" };

interface OneStage {
  report: StageReport;
  output?: StageOutput;
  usage: UsageRecord[];
  failure?: string;
}

/**
 * Runs one stage so that nothing it does can take the run down with it: an
 * exception, a hang and a malformed return value all end as a report line.
 */
async function runOne(
  name: string,
  origin: StageOutput["origin"],
  call: (ctx: StageContext) => Promise<unknown>,
  ctx: StageContext,
  deps: StageRunDeps,
): Promise<OneStage> {
  function finished(
    status: StageReport["status"],
    ms: number,
    problem?: { error?: string; failure: string },
  ): OneStage {
    const report: StageReport = {
      name,
      status,
      ms,
      ...(problem?.error ? { error: problem.error } : {}),
    };
    ctx.trace.emit({
      type: "stage.finished",
      data: { stage: name, status, ms, ...(report.error ? { error: report.error } : {}) },
    });
    return { report, usage: [], ...(problem ? { failure: problem.failure } : {}) };
  }

  if (ctx.signal.aborted) {
    return finished("skipped", 0, { failure: `the run was stopped before ${name} started` });
  }

  // Each stage gets its own signal, so one that passes its deadline can be told
  // to stop without stopping the others.
  const stop = new AbortController();
  ctx.trace.emit({ type: "stage.started", data: { stage: name } });
  const startedAt = deps.now().getTime();

  let timer: NodeJS.Timeout | undefined;
  let onRunStopped: () => void = () => {};
  const outcome = await new Promise<Outcome>((resolve) => {
    onRunStopped = () => {
      stop.abort();
      // A stage that returns as soon as it is told to stop keeps its result.
      setImmediate(() => resolve({ kind: "stopped" }));
    };
    ctx.signal.addEventListener("abort", onRunStopped, { once: true });
    timer = setTimeout(() => resolve({ kind: "timeout" }), deps.stageTimeoutMs);
    Promise.resolve()
      .then(() => call({ ...ctx, signal: stop.signal }))
      .then(
        (value) => resolve({ kind: "returned", value }),
        (error: unknown) => resolve({ kind: "threw", error }),
      );
  });
  clearTimeout(timer);
  ctx.signal.removeEventListener("abort", onRunStopped);
  const ms = Math.max(0, deps.now().getTime() - startedAt);

  if (outcome.kind === "stopped") {
    return finished("skipped", ms, { failure: `the run was stopped while ${name} was running` });
  }
  if (outcome.kind === "timeout") {
    stop.abort();
    const error = `did not finish within ${deps.stageTimeoutMs} ms`;
    return finished("timeout", ms, { error, failure: `${name} ${error}` });
  }
  if (outcome.kind === "threw") {
    const error = errorText(outcome.error);
    return finished("failed", ms, { error, failure: `${name} failed: ${error}` });
  }

  const value = outcome.value as { candidates?: unknown; usage?: unknown } | null | undefined;
  if (!Array.isArray(value?.candidates)) {
    const error = "returned no list of candidates";
    return finished("failed", ms, { error, failure: `${name} failed: ${error}` });
  }

  // Usage is what the cost report is built from. A record that does not match
  // the contract is left out and the trace says so, rather than guessing.
  const usage: UsageRecord[] = [];
  if (value.usage !== undefined) {
    const reported: unknown[] = Array.isArray(value.usage) ? value.usage : [value.usage];
    for (const raw of reported) {
      const parsed = UsageRecord.safeParse(raw);
      if (parsed.success) usage.push(parsed.data);
    }
    const ignored = reported.length - usage.length;
    if (ignored > 0) {
      ctx.trace.emit({
        type: "error",
        data: { stage: name, message: `ignored ${ignored} malformed usage record(s)` },
      });
    }
  }

  return {
    ...finished("ok", ms),
    output: { source: name, origin, candidates: value.candidates },
    usage,
  };
}

/**
 * Runs the deterministic checks one after another, then the finders at the
 * same time.
 *
 * Checks go first because they are cheap and certain. Finders are independent
 * of each other, so running them together costs nothing but wall-clock time
 * saved. No stage can fail the run: the caller marks it `partial` when
 * `failures` is not empty.
 */
export async function runChecksAndFinders(
  stages: { checks: readonly Check[]; finders: readonly Finder[] },
  ctx: StageContext,
  deps: StageRunDeps,
): Promise<StageRun> {
  const results: OneStage[] = [];
  for (const check of stages.checks) {
    results.push(
      await runOne(`check:${check.name}`, "check", (stageCtx) => check.run(stageCtx), ctx, deps),
    );
  }
  results.push(
    ...(await Promise.all(
      stages.finders.map((finder) =>
        runOne(`finder:${finder.name}`, "finder", (stageCtx) => finder.find(stageCtx), ctx, deps),
      ),
    )),
  );

  return {
    outputs: results.flatMap((result) => (result.output ? [result.output] : [])),
    reports: results.map((result) => result.report),
    usage: results.flatMap((result) => result.usage),
    failures: results.flatMap((result) => (result.failure ? [result.failure] : [])),
  };
}
