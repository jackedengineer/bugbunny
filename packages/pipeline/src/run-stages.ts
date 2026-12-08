import { type Candidate, type StageReport, UsageRecord, VerifierVerdict } from "@bugbunny/shared";
import type { StageOutput } from "./gate/validate.ts";
import type { Check, Finder, StageContext, Verifier } from "./stages.ts";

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

interface OneStage<P> {
  report: StageReport;
  /** What the stage returned, when it returned something usable. */
  payload?: P;
  usage: UsageRecord[];
  failure?: string;
}

type Read<P> = { ok: true; payload: P } | { ok: false; error: string };

/**
 * Runs one stage so that nothing it does can take the run down with it: an
 * exception, a hang and a malformed return value all end as a report line.
 * `read` decides whether the value the stage returned is usable.
 */
async function runOne<P>(
  name: string,
  call: (ctx: StageContext) => Promise<unknown>,
  read: (value: unknown) => Read<P>,
  ctx: StageContext,
  deps: StageRunDeps,
): Promise<OneStage<P>> {
  function finished(
    status: StageReport["status"],
    ms: number,
    problem?: { error?: string; failure: string },
  ): OneStage<P> {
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

  const result = read(outcome.value);
  if (!result.ok) {
    return finished("failed", ms, {
      error: result.error,
      failure: `${name} failed: ${result.error}`,
    });
  }

  // Usage is what the cost report is built from. A record that does not match
  // the contract is left out and the trace says so, rather than guessing.
  const usage: UsageRecord[] = [];
  const reportedUsage = (outcome.value as { usage?: unknown }).usage;
  if (reportedUsage !== undefined) {
    const reported: unknown[] = Array.isArray(reportedUsage) ? reportedUsage : [reportedUsage];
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

  return { ...finished("ok", ms), payload: result.payload, usage };
}

/** Reads the list a stage is expected to return under `key`. */
function listUnder(key: "candidates" | "verdicts"): (value: unknown) => Read<unknown[]> {
  return (value) => {
    const list = (value as Record<string, unknown> | null | undefined)?.[key];
    return Array.isArray(list)
      ? { ok: true, payload: list }
      : { ok: false, error: `returned no list of ${key}` };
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
  const results: Array<OneStage<unknown[]> & { origin: StageOutput["origin"] }> = [];
  for (const check of stages.checks) {
    const name = `check:${check.name}`;
    const result = await runOne(name, (c) => check.run(c), listUnder("candidates"), ctx, deps);
    results.push({ ...result, origin: "check" });
  }
  const found = await Promise.all(
    stages.finders.map((finder) =>
      runOne(`finder:${finder.name}`, (c) => finder.find(c), listUnder("candidates"), ctx, deps),
    ),
  );
  results.push(...found.map((result) => ({ ...result, origin: "finder" as const })));

  return {
    outputs: results.flatMap((result) =>
      result.payload
        ? [{ source: result.report.name, origin: result.origin, candidates: result.payload }]
        : [],
    ),
    reports: results.map((result) => result.report),
    usage: results.flatMap((result) => result.usage),
    failures: results.flatMap((result) => (result.failure ? [result.failure] : [])),
  };
}

export interface VerifierRun {
  report: StageReport;
  /** Rulings that match the contract and are about a candidate that was asked about. */
  verdicts: VerifierVerdict[];
  usage: UsageRecord[];
  /** Why the rulings are missing, when they are. */
  failure?: string;
}

/**
 * Asks the verifier about the given candidates, behind the same isolation as
 * any other stage. A verifier that fails leaves every candidate unverified;
 * the gate then holds them back, which is the safe direction to fail in.
 */
export async function runVerifier(
  verifier: Verifier,
  candidates: Candidate[],
  ctx: StageContext,
  deps: StageRunDeps,
): Promise<VerifierRun> {
  const name = "verifier";
  const result = await runOne(
    name,
    (c) => verifier.verify(candidates, c),
    listUnder("verdicts"),
    ctx,
    deps,
  );

  const asked = new Set(candidates.map((candidate) => candidate.id));
  const verdicts: VerifierVerdict[] = [];
  for (const raw of result.payload ?? []) {
    const parsed = VerifierVerdict.safeParse(raw);
    if (parsed.success && asked.has(parsed.data.candidateId)) verdicts.push(parsed.data);
  }
  const ignored = (result.payload?.length ?? 0) - verdicts.length;
  if (ignored > 0) {
    ctx.trace.emit({
      type: "error",
      data: {
        stage: name,
        message: `ignored ${ignored} ruling(s) that were malformed or about a candidate that was not asked about`,
      },
    });
  }

  return {
    report: result.report,
    verdicts,
    usage: result.usage,
    ...(result.failure ? { failure: result.failure } : {}),
  };
}
