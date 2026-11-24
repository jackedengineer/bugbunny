import { randomUUID } from "node:crypto";
import {
  GATE_STEPS,
  type GateStep,
  Limits,
  ReviewInput,
  type RunReport,
  RunResult,
  type RunStatus,
  type TraceEvent,
} from "@review-qa/shared";
import { computeChangeSet } from "./diff/compute.ts";
import { mergeBase, resolveCommit } from "./git/refs.ts";
import type { Stages } from "./stages.ts";
import { createTraceWriter } from "./trace/writer.ts";

export type {
  Check,
  Depth,
  Finder,
  StageContext,
  Stages,
  TriageStage,
  Verifier,
} from "./stages.ts";

export interface ReviewDeps {
  now: () => Date;
  newRunId: () => string;
  /** Receives each trace event as it happens. */
  onEvent?: (event: TraceEvent) => void;
}

export type Review = (input: ReviewInput, stages?: Partial<Stages>) => Promise<RunResult>;

function emptyTally(): Record<GateStep, number> {
  return Object.fromEntries(GATE_STEPS.map((step) => [step, 0])) as Record<GateStep, number>;
}

/**
 * Builds a `review` function around its dependencies. Tests inject a fixed
 * clock and run id; everyone else uses the exported `review`.
 */
export function createReview(deps: ReviewDeps): Review {
  return async (rawInput, _stages = {}) => {
    const input = ReviewInput.parse(rawInput);
    const runId = deps.newRunId();
    const startedAt = deps.now().toISOString();
    const trace = createTraceWriter({
      runId,
      now: deps.now,
      ...(deps.onEvent ? { sink: deps.onEvent } : {}),
    });

    const refs: Pick<RunReport, "base" | "head" | "mergeBase"> = {
      base: { ref: input.base, sha: null },
      head: { ref: input.head, sha: null },
      mergeBase: null,
    };

    let filesReviewed = 0;
    let filesExcluded: RunReport["files"]["excluded"] = [];
    let filesNotReviewed: string[] = [];

    function finish(status: RunStatus, partialReasons: string[]): RunResult {
      trace.emit({ type: "run.finished", data: { status, findings: 0, heldBack: 0 } });
      // A run that did not complete must never read as a clean bill of health.
      const verdictMarkdown =
        status === "complete" ? "All clear" : `Review incomplete: ${partialReasons.join("; ")}`;
      return RunResult.parse({
        runId,
        status,
        findings: [],
        heldBack: { count: 0, byStep: emptyTally() },
        verdictMarkdown,
        report: {
          runId,
          status,
          startedAt,
          finishedAt: deps.now().toISOString(),
          ...refs,
          depth: null,
          stages: [],
          files: {
            reviewed: filesReviewed,
            excluded: filesExcluded,
            notReviewed: filesNotReviewed,
          },
          usage: [],
          partialReasons,
        },
        snapshots: { candidates: [], afterVerifier: [], afterGate: [] },
      });
    }

    trace.emit({
      type: "run.started",
      data: { repoPath: input.repoPath, base: input.base, head: input.head },
    });

    const base = await resolveCommit(input.repoPath, input.base);
    if (!base.ok) return finish("failed", [`base: ${base.message}`]);
    refs.base.sha = base.sha;

    const head = await resolveCommit(input.repoPath, input.head);
    if (!head.ok) return finish("failed", [`head: ${head.message}`]);
    refs.head.sha = head.sha;

    const fork = await mergeBase(input.repoPath, base.sha, head.sha);
    if (!fork.ok) return finish("failed", [fork.message]);
    refs.mergeBase = fork.sha;

    trace.emit({
      type: "refs.resolved",
      data: { baseSha: base.sha, headSha: head.sha, mergeBase: fork.sha },
    });

    const diff = await computeChangeSet(
      input.repoPath,
      fork.sha,
      head.sha,
      Limits.parse(input.limits ?? {}),
    );
    if (!diff.ok) return finish("failed", [diff.message]);
    const { files } = diff.changeSet;
    filesExcluded = files.flatMap((file) =>
      file.exclusion ? [{ path: file.path, reason: file.exclusion }] : [],
    );
    filesNotReviewed = files.filter((file) => file.notReviewed).map((file) => file.path);
    filesReviewed = files.length - filesExcluded.length - filesNotReviewed.length;
    trace.emit({
      type: "diff.computed",
      data: {
        files: files.length,
        reviewable: filesReviewed,
        excluded: filesExcluded.length,
        notReviewed: filesNotReviewed.length,
      },
    });

    if (filesNotReviewed.length > 0) {
      return finish("partial", [
        `the change is over the size limit; not reviewed: ${filesNotReviewed.join(", ")}`,
      ]);
    }
    return finish("complete", []);
  };
}

/** Reviews the change between two refs of a local git repository. */
export const review: Review = createReview({
  now: () => new Date(),
  newRunId: () => `run_${randomUUID()}`,
});
