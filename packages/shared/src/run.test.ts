import { describe, expect, it } from "vitest";
import { GATE_STEPS, GateConfig, Limits, ReviewInput, RunResult, UsageRecord } from "./run.ts";

const sha = "a".repeat(40);

const report = {
  runId: "run_1",
  status: "complete",
  startedAt: "2026-11-24T10:00:00.000Z",
  finishedAt: "2026-11-24T10:00:01.000Z",
  base: { ref: "main", sha },
  head: { ref: "HEAD", sha },
  mergeBase: sha,
  depth: null,
  stages: [],
  files: { reviewed: 0, excluded: [], notReviewed: [] },
  usage: [],
  partialReasons: [],
} as const;

const emptyResult = {
  runId: "run_1",
  status: "complete",
  findings: [],
  heldBack: {
    count: 0,
    byStep: Object.fromEntries(GATE_STEPS.map((step) => [step, 0])),
  },
  verdictMarkdown: "All clear",
  report,
  snapshots: { candidates: [], afterVerifier: [], afterGate: [] },
};

describe("GateConfig", () => {
  it("defaults to a confidence floor of 0.7, a cap of 5 and required verification", () => {
    const config = GateConfig.parse({});
    expect(config.minConfidence).toBe(0.7);
    expect(config.maxFindings).toBe(5);
    expect(config.requireVerification).toBe(true);
  });

  it("holds back pre-existing findings by default", () => {
    expect(GateConfig.parse({}).holdBackPreExisting).toBe(true);
  });

  it("never suppresses secrets by default", () => {
    expect(GateConfig.parse({}).criticalAreas).toContain("secret");
  });

  it("rejects a cap below one", () => {
    expect(GateConfig.safeParse({ maxFindings: 0 }).success).toBe(false);
  });
});

describe("Limits", () => {
  it("defaults to 150 files and 4,000 changed lines", () => {
    expect(Limits.parse({})).toEqual({ maxFiles: 150, maxChangedLines: 4000 });
  });
});

describe("ReviewInput", () => {
  it("accepts a repository path and two refs", () => {
    const input = { repoPath: "/tmp/repo", base: "main", head: "HEAD" };
    expect(ReviewInput.safeParse(input).success).toBe(true);
  });

  it("rejects an empty ref", () => {
    const input = { repoPath: "/tmp/repo", base: "", head: "HEAD" };
    expect(ReviewInput.safeParse(input).success).toBe(false);
  });
});

describe("UsageRecord", () => {
  it("rejects negative token counts", () => {
    const usage = {
      stage: "finder:correctness",
      tier: "mid",
      model: "example-model",
      calls: 1,
      inputTokens: -1,
      cachedInputTokens: 0,
      outputTokens: 10,
      costUsd: 0.01,
    };
    expect(UsageRecord.safeParse(usage).success).toBe(false);
  });

  const record = {
    stage: "finder:correctness",
    tier: "mid",
    model: "example-model",
    calls: 1,
    inputTokens: 1_000,
    cachedInputTokens: 600,
    outputTokens: 10,
    costUsd: 0.01,
  };

  it("counts tokens written to the cache, and reads a record from before that field as none", () => {
    expect(UsageRecord.parse(record).cacheWriteInputTokens).toBe(0);
    expect(UsageRecord.parse({ ...record, cacheWriteInputTokens: 400 }).cacheWriteInputTokens).toBe(
      400,
    );
  });

  it("rejects a record whose cached parts add up to more than its input", () => {
    // Input is everything that was sent. What was read from the cache and
    // what was written to it are parts of that, so they cannot exceed it.
    expect(UsageRecord.safeParse({ ...record, cacheWriteInputTokens: 401 }).success).toBe(false);
    expect(UsageRecord.safeParse({ ...record, cachedInputTokens: 1_001 }).success).toBe(false);
  });
});

describe("RunResult", () => {
  it("accepts an empty complete run", () => {
    expect(RunResult.safeParse(emptyResult).success).toBe(true);
  });

  it("rejects a status outside complete, partial, skipped, failed", () => {
    expect(RunResult.safeParse({ ...emptyResult, status: "done" }).success).toBe(false);
  });

  it("rejects a held-back tally that omits a gate step", () => {
    const result = { ...emptyResult, heldBack: { count: 0, byStep: { cap: 0 } } };
    expect(RunResult.safeParse(result).success).toBe(false);
  });

  it("accepts a failed run whose refs were never resolved", () => {
    const failed = {
      ...emptyResult,
      status: "failed",
      verdictMarkdown: "Review incomplete",
      report: {
        ...report,
        status: "failed",
        base: { ref: "no-such-branch", sha: null },
        mergeBase: null,
        partialReasons: ["no commit found for no-such-branch"],
      },
    };
    expect(RunResult.safeParse(failed).success).toBe(true);
  });

  it("rejects a commit id that is not a full hash", () => {
    const result = { ...emptyResult, report: { ...report, mergeBase: "abc123" } };
    expect(RunResult.safeParse(result).success).toBe(false);
  });
});

describe("GATE_STEPS", () => {
  it("lists validation first, then the seven gate steps in the spec's order", () => {
    expect(GATE_STEPS).toEqual([
      "validation",
      "location",
      "pre-existing",
      "verification",
      "merge",
      "threshold",
      "suppression",
      "cap",
    ]);
  });
});
