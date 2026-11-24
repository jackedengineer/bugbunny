import { z } from "zod";
import { Candidate, VerifierVerdict } from "./finding.ts";
import { GateStep, RunStatus } from "./run.ts";

/**
 * One line of a run's trace. The envelope is the same for every event;
 * `type` selects the shape of `data`.
 *
 * The test of this contract: from the trace alone, anyone can answer why
 * a given candidate was or was not posted.
 */
const envelope = {
  /** Schema version of the trace format. */
  v: z.literal(1),
  runId: z.string().min(1),
  seq: z.number().int().min(0),
  ts: z.iso.datetime(),
};

function event<T extends string, D extends z.ZodType>(type: T, data: D) {
  return z.object({ ...envelope, type: z.literal(type), data });
}

const stageName = z.string().min(1);

export const TraceEvent = z.discriminatedUnion("type", [
  event("run.started", z.object({ repoPath: z.string(), base: z.string(), head: z.string() })),
  event(
    "refs.resolved",
    z.object({ baseSha: z.string(), headSha: z.string(), mergeBase: z.string() }),
  ),
  event(
    "diff.computed",
    z.object({
      files: z.number().int().min(0),
      reviewable: z.number().int().min(0),
      excluded: z.number().int().min(0),
      notReviewed: z.number().int().min(0),
    }),
  ),
  event(
    "triage.decided",
    z.object({ depth: z.enum(["skip", "standard", "deep"]), reason: z.string().min(1) }),
  ),
  event("stage.started", z.object({ stage: stageName })),
  event(
    "stage.finished",
    z.object({
      stage: stageName,
      status: z.enum(["ok", "failed", "timeout", "skipped"]),
      ms: z.number().min(0),
      error: z.string().optional(),
    }),
  ),
  event("candidate.emitted", z.object({ candidate: Candidate })),
  event("candidate.rejected", z.object({ source: stageName, reason: z.string().min(1) })),
  event("verifier.verdict", z.object({ verdict: VerifierVerdict })),
  event(
    "gate.decision",
    z.object({
      candidateId: z.string().min(1),
      step: GateStep,
      action: z.enum(["kept", "dropped", "merged"]),
      reason: z.string().min(1),
      /** For a merge: the candidate this one was folded into. */
      mergedInto: z.string().min(1).optional(),
    }),
  ),
  event("error", z.object({ stage: stageName.optional(), message: z.string().min(1) })),
  event(
    "run.finished",
    z.object({
      status: RunStatus,
      findings: z.number().int().min(0),
      heldBack: z.number().int().min(0),
    }),
  ),
  // Other modules record their own events here (for example a model call),
  // without this contract having to know their shape.
  event("ext", z.object({ name: z.string().min(1), payload: z.unknown() })),
]);
export type TraceEvent = z.infer<typeof TraceEvent>;

/** An event before the writer adds the envelope. */
export type TraceEventBody = {
  [E in TraceEvent as E["type"]]: { type: E["type"]; data: E["data"] };
}[TraceEvent["type"]];
