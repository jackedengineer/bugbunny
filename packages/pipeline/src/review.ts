import { randomUUID } from "node:crypto";
import {
  type Candidate,
  type Finding,
  GateConfig,
  Limits,
  ReviewInput,
  type RunReport,
  RunResult,
  type RunStatus,
  type StageReport,
  type TraceEvent,
  type UsageRecord,
  type VerifierVerdict,
} from "@bugbunny/shared";
import { secretScan } from "./checks/secret-scan.ts";
import { computeChangeSet } from "./diff/compute.ts";
import { gateDecide, gateIntake, tally } from "./gate/run-gate.ts";
import { loadSuppressionStore, NO_SUPPRESSIONS } from "./gate/suppression.ts";
import type { GateDecision } from "./gate/types.ts";
import { mergeBase, resolveCommit } from "./git/refs.ts";
import { prepareOutputDir, writeOutputs } from "./output/write.ts";
import { renderVerdict } from "./render/verdict.ts";
import { errorText, runChecksAndFinders, runVerifier } from "./run-stages.ts";
import { createGitRuntime } from "./runtime/git-runtime.ts";
import type { Depth, StageContext, Stages } from "./stages.ts";
import { createTraceWriter } from "./trace/writer.ts";
import { ruleBasedTriage, triageByRules } from "./triage/rules.ts";
import { sumUsage } from "./usage.ts";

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
  /** How long one stage may run before the run goes on without it. Five minutes by default. */
  stageTimeoutMs?: number;
  /** Hosts the verdict may link to, for example where evidence is stored. None by default. */
  allowedLinkHosts?: readonly string[];
}

export type Review = (
  input: ReviewInput,
  stages?: Partial<Stages>,
  options?: ReviewOptions,
) => Promise<RunResult>;

const DEPTHS: readonly Depth[] = ["skip", "standard", "deep"];
const DEFAULT_STAGE_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Builds a `review` function around its dependencies. Tests inject a fixed
 * clock and run id; everyone else uses the exported `review`.
 */
export function createReview(deps: ReviewDeps): Review {
  return async (rawInput, givenStages = {}, options = {}) => {
    const input = ReviewInput.parse(rawInput);
    const stages: Stages = {
      triage: ruleBasedTriage,
      checks: [secretScan],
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

    // What the run has produced so far. `finish` reports whatever is here, so
    // a run that stops early still accounts for the work it did.
    const stageReports: StageReport[] = [];
    const usage: UsageRecord[] = [];
    const decisions: GateDecision[] = [];
    let rejectedAtValidation = 0;
    let findings: Finding[] = [];
    let candidates: Candidate[] = [];
    let afterVerifier: Candidate[] = [];

    /** `reasons` says why the run is not complete, or for a skip, why there was nothing to do. */
    function build(status: RunStatus, reasons: string[]): RunResult {
      const heldBack = tally(rejectedAtValidation, decisions);
      return RunResult.parse({
        runId,
        status,
        findings,
        heldBack,
        verdictMarkdown: renderVerdict(
          {
            status,
            findings,
            heldBack,
            reasons,
            head: refs.head.sha,
            filesReviewed,
            filesNotReviewed,
          },
          { allowedLinkHosts: options.allowedLinkHosts ?? [] },
        ),
        report: {
          runId,
          status,
          startedAt,
          finishedAt: deps.now().toISOString(),
          ...refs,
          depth,
          stages: stageReports,
          files: {
            reviewed: filesReviewed,
            excluded: filesExcluded,
            notReviewed: filesNotReviewed,
          },
          usage: sumUsage(usage),
          partialReasons: status === "skipped" ? [] : reasons,
        },
        snapshots: { candidates, afterVerifier, afterGate: findings },
      });
    }

    // False once the output directory is known to be unusable.
    let canWrite = input.outDir !== undefined;

    async function finish(status: RunStatus, reasons: string[]): Promise<RunResult> {
      trace.emit({
        type: "run.finished",
        data: {
          status,
          findings: findings.length,
          heldBack: tally(rejectedAtValidation, decisions).count,
        },
      });
      const result = build(status, reasons);
      if (input.outDir === undefined || !canWrite) return result;

      const written = await writeOutputs(input.outDir, result, trace.toJsonl());
      if (written.ok) return result;
      // The caller asked for files and did not get them. Reporting success
      // would leave them looking for a trace that is not there.
      trace.emit({ type: "error", data: { message: written.message } });
      return build("failed", [...reasons, written.message]);
    }

    trace.emit({
      type: "run.started",
      data: { repoPath: input.repoPath, base: input.base, head: input.head },
    });

    if (input.outDir !== undefined) {
      const prepared = await prepareOutputDir(input.outDir);
      if (!prepared.ok) {
        canWrite = false;
        return finish("failed", [prepared.message]);
      }
    }

    // Read before anything expensive: a suppression file that cannot be
    // understood would bring back every finding the team has dismissed.
    const gate = GateConfig.parse(input.gate ?? {});
    let store = NO_SUPPRESSIONS;
    if (gate.suppressionFile) {
      const loaded = await loadSuppressionStore(gate.suppressionFile);
      if (!loaded.ok) return finish("failed", [loaded.message]);
      store = loaded.store;
    }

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
        ? [
            `the change is over the size limit; ${filesNotReviewed.length} ${
              filesNotReviewed.length === 1 ? "file was" : "files were"
            } not reviewed`,
          ]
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
      trace.emit({ type: "error", data: { stage: "triage", message: errorText(error) } });
      decision = triageByRules(changeSet);
    }
    depth = decision.depth;
    trace.emit({
      type: "triage.decided",
      data: { depth, reason: decision.reason || "no reason given" },
    });

    // A skip means nothing here is worth a model call. The deterministic
    // checks still run: they cost milliseconds, and a key pasted into a README
    // is as leaked as one pasted into code.
    const skip = decision.depth === "skip";
    const stageContext: StageContext = {
      ...context,
      depth: decision.depth === "skip" ? "standard" : decision.depth,
    };
    const toRun = skip ? { checks: stages.checks, finders: [] } : stages;
    const verifier = skip ? null : stages.verifier;
    const stageDeps = {
      now: deps.now,
      stageTimeoutMs: options.stageTimeoutMs ?? DEFAULT_STAGE_TIMEOUT_MS,
    };

    const proposed = await runChecksAndFinders(toRun, stageContext, stageDeps);
    stageReports.push(...proposed.reports);
    usage.push(...proposed.usage);
    partialReasons.push(...proposed.failures);

    // The first half of the gate needs no model. It runs before the verifier
    // so that the verifier is never paid to rule on a candidate that could not
    // be posted anyway.
    let nextCandidate = 1;
    const intake = await gateIntake({
      outputs: proposed.outputs,
      runtime,
      changeSet,
      config: gate,
      nextId: () => `c_${nextCandidate++}`,
    });
    candidates = intake.candidates;
    rejectedAtValidation = intake.rejected.length;
    for (const candidate of candidates) {
      trace.emit({ type: "candidate.emitted", data: { candidate } });
    }
    for (const rejected of intake.rejected) {
      trace.emit({ type: "candidate.rejected", data: rejected });
    }
    const record = (made: readonly GateDecision[]) => {
      decisions.push(...made);
      for (const decision of made) trace.emit({ type: "gate.decision", data: decision });
    };
    record(intake.decisions);

    // Deterministic checks are their own proof; only what a finder proposed
    // needs a second opinion.
    const toVerify = intake.items
      .map((item) => item.candidate)
      .filter((candidate) => candidate.origin === "finder");
    let verdicts: VerifierVerdict[] = [];
    if (verifier && toVerify.length > 0) {
      const ruled = await runVerifier(verifier, toVerify, stageContext, stageDeps);
      stageReports.push(ruled.report);
      usage.push(...ruled.usage);
      if (ruled.failure) partialReasons.push(ruled.failure);
      verdicts = ruled.verdicts;
      for (const verdict of verdicts) trace.emit({ type: "verifier.verdict", data: { verdict } });
    }

    const decided = gateDecide({ items: intake.items, verdicts, config: gate, store });
    afterVerifier = decided.afterVerifier;
    findings = decided.findings;
    record(decided.decisions);

    // Files left out by the size limit were never looked at, and a failed
    // stage never answered: neither may read as a clean result.
    if (partialReasons.length > 0) return finish("partial", partialReasons);
    // "Nothing to review" would be untrue of a change a check found fault with.
    if (skip && findings.length === 0) return finish("skipped", [decision.reason]);
    return finish("complete", []);
  };
}

/** Reviews the change between two refs of a local git repository. */
export const review: Review = createReview({
  now: () => new Date(),
  newRunId: () => `run_${randomUUID()}`,
});
