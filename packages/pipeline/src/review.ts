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
} from "@bugbunny/shared";
import { computeChangeSet } from "./diff/compute.ts";
import { mergeBase, resolveCommit } from "./git/refs.ts";
import { createGitRuntime } from "./runtime/git-runtime.ts";
import type { Depth, Stages } from "./stages.ts";
import { createTraceWriter } from "./trace/writer.ts";
import { ruleBasedTriage, triageByRules } from "./triage/rules.ts";

export type {
  Check,
  Depth,
  Finder,
  StageContext,
  Stages,
  TriageContext,
  TriageStage,
  Verifier,
} from "./stages.ts";

export interface ReviewDeps {
  now: () => Date;
  newRunId: () => string;
  /** Receives each trace event as it happens. */
  onEvent?: (event: TraceEvent) => void;
}

export interface ReviewOptions {
  /** Fires when the caller wants the run to stop, for example on a newer push. */
  signal?: AbortSignal;
}

export type Review = (
  input: ReviewInput,
  stages?: Partial<Stages>,
  options?: ReviewOptions,
) => Promise<RunResult>;

const DEPTHS: readonly Depth[] = ["skip", "standard", "deep"];

function emptyTally(): Record<GateStep, number> {
  return Object.fromEntries(GATE_STEPS.map((step) => [step, 0])) as Record<GateStep, number>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Builds a `review` function around its dependencies. Tests inject a fixed
 * clock and run id; everyone else uses the exported `review`.
 */
export function createReview(deps: ReviewDeps): Review {
  return async (rawInput, givenStages = {}, options = {}) => {
    const input = ReviewInput.parse(rawInput);
    const stages: Stages = {
      triage: ruleBasedTriage,
      checks: [],
      finders: [],
      verifier: null,
      ...givenStages,
    };
    const signal = options.signal ?? new AbortController().signal;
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

    let depth: Depth | null = null;
    let filesReviewed = 0;
    let filesExcluded: RunReport["files"]["excluded"] = [];
    let filesNotReviewed: string[] = [];

    /** `reasons` says why the run is not complete, or for a skip, why there was nothing to do. */
    function finish(status: RunStatus, reasons: string[]): RunResult {
      trace.emit({ type: "run.finished", data: { status, findings: 0, heldBack: 0 } });
      // A run that did not complete must never read as a clean bill of health.
      const verdictMarkdown =
        status === "complete"
          ? "All clear"
          : status === "skipped"
            ? `Nothing to review: ${reasons.join("; ")}`
            : `Review incomplete: ${reasons.join("; ")}`;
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
          depth,
          stages: [],
          files: {
            reviewed: filesReviewed,
            excluded: filesExcluded,
            notReviewed: filesNotReviewed,
          },
          usage: [],
          partialReasons: status === "skipped" ? [] : reasons,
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
    const { changeSet } = diff;
    const { files } = changeSet;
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
    const partialReasons =
      filesNotReviewed.length > 0
        ? [`the change is over the size limit; not reviewed: ${filesNotReviewed.join(", ")}`]
        : [];

    const runtime = createGitRuntime({
      repoPath: input.repoPath,
      headSha: head.sha,
      baseSha: fork.sha,
    });
    const context = { runtime, changeSet, trace, signal };

    // Triage decides whether anything expensive runs at all. If a supplied
    // stage fails or answers nonsense, the path rules decide instead.
    let decision: { depth: Depth; reason: string };
    try {
      decision = await stages.triage.decide(context);
      if (!DEPTHS.includes(decision.depth)) {
        throw new Error(`triage returned an unknown depth: ${String(decision.depth)}`);
      }
    } catch (error) {
      trace.emit({ type: "error", data: { stage: "triage", message: messageOf(error) } });
      decision = triageByRules(changeSet);
    }
    depth = decision.depth;
    trace.emit({
      type: "triage.decided",
      data: { depth, reason: decision.reason || "no reason given" },
    });

    if (depth === "skip") {
      // Files left out by the size limit were never looked at, so "nothing to
      // review" would be untrue for them.
      return partialReasons.length > 0
        ? finish("partial", partialReasons)
        : finish("skipped", [decision.reason]);
    }

    return partialReasons.length > 0 ? finish("partial", partialReasons) : finish("complete", []);
  };
}

/** Reviews the change between two refs of a local git repository. */
export const review: Review = createReview({
  now: () => new Date(),
  newRunId: () => `run_${randomUUID()}`,
});
