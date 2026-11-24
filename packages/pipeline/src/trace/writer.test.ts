import { TraceEvent } from "@review-qa/shared";
import { describe, expect, it } from "vitest";
import { createTraceWriter } from "./writer.ts";

function fixedClock(): () => Date {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 10, 24, 10, 0, tick++));
}

describe("createTraceWriter", () => {
  it("numbers events from zero and stamps each with the injected clock", () => {
    const trace = createTraceWriter({ runId: "run_1", now: fixedClock() });

    trace.emit({ type: "run.started", data: { repoPath: "/r", base: "main", head: "HEAD" } });
    trace.emit({ type: "error", data: { message: "boom" } });

    expect(trace.events().map((event) => [event.seq, event.ts])).toEqual([
      [0, "2026-11-24T10:00:00.000Z"],
      [1, "2026-11-24T10:00:01.000Z"],
    ]);
  });

  it("produces events that validate against the trace contract", () => {
    const trace = createTraceWriter({ runId: "run_1", now: fixedClock() });

    trace.emit({ type: "triage.decided", data: { depth: "deep", reason: "touches auth" } });

    const [event] = trace.events();
    expect(TraceEvent.safeParse(event).success).toBe(true);
    expect(event).toMatchObject({ v: 1, runId: "run_1", type: "triage.decided" });
  });

  it("throws when an event's data does not match its type", () => {
    const trace = createTraceWriter({ runId: "run_1", now: fixedClock() });

    // A deliberately malformed event, as a buggy stage might emit.
    const malformed = { type: "gate.decision", data: { candidateId: "c_1" } } as never;

    expect(() => trace.emit(malformed)).toThrow();
    expect(trace.events()).toHaveLength(0);
  });

  it("serialises to one JSON object per line", () => {
    const trace = createTraceWriter({ runId: "run_1", now: fixedClock() });
    trace.emit({ type: "stage.started", data: { stage: "checks" } });
    trace.emit({ type: "stage.finished", data: { stage: "checks", status: "ok", ms: 3 } });

    const lines = trace.toJsonl().trimEnd().split("\n");

    expect(lines).toHaveLength(2);
    expect(lines.map((line) => JSON.parse(line).type)).toEqual(["stage.started", "stage.finished"]);
    expect(trace.toJsonl().endsWith("\n")).toBe(true);
  });

  it("passes each event to the sink as it is emitted", () => {
    const seen: string[] = [];
    const trace = createTraceWriter({
      runId: "run_1",
      now: fixedClock(),
      sink: (event) => seen.push(event.type),
    });

    trace.emit({ type: "error", data: { message: "first" } });
    trace.emit({ type: "error", data: { message: "second" } });

    expect(seen).toEqual(["error", "error"]);
  });
});
