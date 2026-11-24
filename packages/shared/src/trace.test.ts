import { describe, expect, it } from "vitest";
import { TraceEvent } from "./trace.ts";

const envelope = { v: 1, runId: "run_1", seq: 0, ts: "2026-11-24T10:00:00.000Z" } as const;

describe("TraceEvent", () => {
  it("accepts a run start event", () => {
    const event = {
      ...envelope,
      type: "run.started",
      data: { repoPath: "/tmp/repo", base: "main", head: "HEAD" },
    };
    expect(TraceEvent.safeParse(event).success).toBe(true);
  });

  it("accepts a gate decision that names the step and the reason", () => {
    const event = {
      ...envelope,
      seq: 7,
      type: "gate.decision",
      data: {
        candidateId: "c_3",
        step: "threshold",
        action: "dropped",
        reason: "confidence 0.4 below 0.7",
      },
    };
    expect(TraceEvent.safeParse(event).success).toBe(true);
  });

  it("rejects a gate decision with no reason", () => {
    const event = {
      ...envelope,
      type: "gate.decision",
      data: { candidateId: "c_3", step: "threshold", action: "dropped" },
    };
    expect(TraceEvent.safeParse(event).success).toBe(false);
  });

  it("rejects an event type the pipeline does not define", () => {
    const event = { ...envelope, type: "made.up", data: {} };
    expect(TraceEvent.safeParse(event).success).toBe(false);
  });

  it("rejects data that belongs to a different event type", () => {
    const event = { ...envelope, type: "run.finished", data: { repoPath: "/tmp/repo" } };
    expect(TraceEvent.safeParse(event).success).toBe(false);
  });

  it("lets another module record its own event under the extension type", () => {
    const event = {
      ...envelope,
      type: "ext",
      data: { name: "model.call", payload: { tokens: 1200 } },
    };
    expect(TraceEvent.safeParse(event).success).toBe(true);
  });

  it("rejects a negative sequence number", () => {
    const event = {
      ...envelope,
      seq: -1,
      type: "error",
      data: { message: "boom" },
    };
    expect(TraceEvent.safeParse(event).success).toBe(false);
  });
});
