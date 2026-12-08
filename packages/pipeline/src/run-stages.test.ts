import type { TraceEvent } from "@bugbunny/shared";
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "./diff/change-set.ts";
import { runChecksAndFinders } from "./run-stages.ts";
import type { Runtime } from "./runtime/types.ts";
import type { Check, Finder, StageContext } from "./stages.ts";
import { failingFinder, hangingFinder, stubCheck, stubFinder } from "./testing/stub-stages.ts";
import { createTraceWriter } from "./trace/writer.ts";

const candidate = { title: "a candidate; its shape is not this module's concern" };

function setup(signal: AbortSignal = new AbortController().signal) {
  const events: TraceEvent[] = [];
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 8, 9, 0, 0, tick++));
  const ctx: StageContext = {
    // Stages in these tests never touch the repository.
    runtime: {} as Runtime,
    changeSet: { fromSha: "a".repeat(40), headSha: "b".repeat(40), files: [] } satisfies ChangeSet,
    depth: "standard",
    trace: createTraceWriter({ runId: "run_test", now, sink: (event) => events.push(event) }),
    signal,
  };
  return { ctx, events, deps: { now, stageTimeoutMs: 40 } };
}

describe("runChecksAndFinders", () => {
  it("collects what each stage returned, labelled with where it came from", async () => {
    const { ctx, deps } = setup();

    const run = await runChecksAndFinders(
      {
        checks: [stubCheck("secrets", [candidate])],
        finders: [stubFinder("logic", [candidate, candidate])],
      },
      ctx,
      deps,
    );

    expect(run.outputs).toEqual([
      { source: "check:secrets", origin: "check", candidates: [candidate] },
      { source: "finder:logic", origin: "finder", candidates: [candidate, candidate] },
    ]);
    expect(run.reports.map((report) => [report.name, report.status])).toEqual([
      ["check:secrets", "ok"],
      ["finder:logic", "ok"],
    ]);
    expect(run.failures).toEqual([]);
  });

  it("finishes every check before any finder starts", async () => {
    const { ctx, deps } = setup();
    const order: string[] = [];
    const slowCheck: Check = {
      name: "slow",
      run: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push("check done");
        return { candidates: [] };
      },
    };
    const finder: Finder = {
      name: "logic",
      find: async () => {
        order.push("finder started");
        return { candidates: [] };
      },
    };

    await runChecksAndFinders({ checks: [slowCheck], finders: [finder] }, ctx, deps);

    expect(order).toEqual(["check done", "finder started"]);
  });

  it("runs finders at the same time, not one after another", async () => {
    const { ctx, deps } = setup();
    // Each finder waits until the other has started. Run in sequence, the first
    // would wait for ever and hit its deadline.
    let aStarted: () => void = () => {};
    let bStarted: () => void = () => {};
    const whenA = new Promise<void>((resolve) => {
      aStarted = resolve;
    });
    const whenB = new Promise<void>((resolve) => {
      bStarted = resolve;
    });
    const a: Finder = {
      name: "a",
      find: async () => {
        aStarted();
        await whenB;
        return { candidates: [] };
      },
    };
    const b: Finder = {
      name: "b",
      find: async () => {
        bStarted();
        await whenA;
        return { candidates: [] };
      },
    };

    const run = await runChecksAndFinders({ checks: [], finders: [a, b] }, ctx, deps);

    expect(run.reports.map((report) => report.status)).toEqual(["ok", "ok"]);
  });

  it("gives each stage the context it was called with", async () => {
    const { ctx, deps } = setup();
    let seen: StageContext | undefined;
    const finder: Finder = {
      name: "logic",
      find: async (received) => {
        seen = received;
        return { candidates: [] };
      },
    };

    await runChecksAndFinders({ checks: [], finders: [finder] }, ctx, deps);

    expect(seen).toMatchObject({
      depth: "standard",
      changeSet: ctx.changeSet,
      runtime: ctx.runtime,
    });
  });

  it("keeps going when a finder throws, and records what happened", async () => {
    const { ctx, events, deps } = setup();

    const run = await runChecksAndFinders(
      {
        checks: [],
        finders: [failingFinder("broken", "model returned 500"), stubFinder("logic", [candidate])],
      },
      ctx,
      deps,
    );

    expect(run.outputs).toEqual([
      { source: "finder:logic", origin: "finder", candidates: [candidate] },
    ]);
    expect(run.reports[0]).toMatchObject({
      name: "finder:broken",
      status: "failed",
      error: "model returned 500",
    });
    expect(run.failures).toEqual(["finder:broken failed: model returned 500"]);
    expect(
      events.find((e) => e.type === "stage.finished" && e.data.stage === "finder:broken")?.data,
    ).toMatchObject({
      status: "failed",
      error: "model returned 500",
    });
  });

  it("stops waiting for a finder that passes its deadline, and tells it to stop", async () => {
    const { ctx, deps } = setup();
    const hanging = hangingFinder("stuck");

    const run = await runChecksAndFinders(
      { checks: [], finders: [hanging, stubFinder("logic", [candidate])] },
      ctx,
      deps,
    );

    expect(run.reports[0]).toMatchObject({ name: "finder:stuck", status: "timeout" });
    expect(run.failures).toEqual(["finder:stuck did not finish within 40 ms"]);
    expect(run.reports[0]?.ms).toBeGreaterThanOrEqual(0);
    expect(run.outputs.map((output) => output.source)).toEqual(["finder:logic"]);
    expect(hanging.wasToldToStop()).toBe(true);
  });

  it("cuts an over-long error short and says that it did", async () => {
    const { ctx, deps } = setup();

    const run = await runChecksAndFinders(
      { checks: [], finders: [failingFinder("broken", "x".repeat(5_000))] },
      ctx,
      deps,
    );

    expect(run.reports[0]?.error).toHaveLength(500 + "… [truncated]".length);
    expect(run.reports[0]?.error?.endsWith("… [truncated]")).toBe(true);
  });

  it("records a check that throws the same way as a finder", async () => {
    const { ctx, deps } = setup();
    const broken: Check = {
      name: "broken",
      run: async () => {
        throw new Error("pattern table is empty");
      },
    };

    const run = await runChecksAndFinders(
      { checks: [broken], finders: [stubFinder("logic", [])] },
      ctx,
      deps,
    );

    expect(run.reports.map((report) => [report.name, report.status])).toEqual([
      ["check:broken", "failed"],
      ["finder:logic", "ok"],
    ]);
    expect(run.failures).toEqual(["check:broken failed: pattern table is empty"]);
  });

  it("treats a stage that returns no list of candidates as failed", async () => {
    const { ctx, deps } = setup();
    const malformed = {
      name: "odd",
      find: async () => ({ findings: [candidate] }),
    } as unknown as Finder;

    const run = await runChecksAndFinders({ checks: [], finders: [malformed] }, ctx, deps);

    expect(run.outputs).toEqual([]);
    expect(run.reports[0]).toMatchObject({ status: "failed" });
  });

  it("collects the usage a finder reports and ignores usage that is malformed", async () => {
    const { ctx, events, deps } = setup();
    const usage = {
      stage: "finder:logic",
      tier: "mid",
      model: "example-model",
      calls: 2,
      inputTokens: 1000,
      cachedInputTokens: 800,
      outputTokens: 50,
      costUsd: 0.01,
    };
    // A finder written before cache writes were counted: its record has no such field.
    const good = {
      name: "logic",
      find: async () => ({ candidates: [], usage: [usage] }),
    } as unknown as Finder;
    const bad = {
      name: "odd",
      find: async () => ({ candidates: [], usage: [{ tokens: "many" }] }),
    } as unknown as Finder;

    const run = await runChecksAndFinders({ checks: [], finders: [good, bad] }, ctx, deps);

    // A record written before cache writes were counted reads as having none.
    expect(run.usage).toEqual([{ ...usage, cacheWriteInputTokens: 0 }]);
    expect(run.reports.map((report) => report.status)).toEqual(["ok", "ok"]);
    expect(events.find((e) => e.type === "error")?.data).toEqual({
      stage: "finder:odd",
      message: "ignored 1 malformed usage record(s)",
    });
  });

  it("starts nothing new once the run has been stopped, and keeps what it has", async () => {
    const controller = new AbortController();
    const { ctx, deps } = setup(controller.signal);
    let secondCheckRan = false;
    let finderRan = false;
    const stopper: Check = {
      name: "first",
      run: async () => {
        controller.abort();
        return { candidates: [candidate] };
      },
    };
    const second: Check = {
      name: "second",
      run: async () => {
        secondCheckRan = true;
        return { candidates: [] };
      },
    };
    const finder: Finder = {
      name: "logic",
      find: async () => {
        finderRan = true;
        return { candidates: [] };
      },
    };

    const run = await runChecksAndFinders(
      { checks: [stopper, second], finders: [finder] },
      ctx,
      deps,
    );

    expect(secondCheckRan).toBe(false);
    expect(finderRan).toBe(false);
    expect(run.outputs).toEqual([
      { source: "check:first", origin: "check", candidates: [candidate] },
    ]);
    expect(run.reports.map((report) => report.status)).toEqual(["ok", "skipped", "skipped"]);
    expect(run.failures).toContain("the run was stopped before check:second started");
  });

  it("abandons a stage that is running when the run is stopped", async () => {
    const controller = new AbortController();
    const { ctx, deps } = setup(controller.signal);
    setTimeout(() => controller.abort(), 5);

    const run = await runChecksAndFinders({ checks: [], finders: [hangingFinder("stuck")] }, ctx, {
      ...deps,
      stageTimeoutMs: 5_000,
    });

    expect(run.reports[0]).toMatchObject({ name: "finder:stuck", status: "skipped" });
    expect(run.failures).toEqual(["the run was stopped while finder:stuck was running"]);
  });
});
