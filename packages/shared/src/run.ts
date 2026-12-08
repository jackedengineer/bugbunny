import { z } from "zod";
import { Candidate, Finding } from "./finding.ts";

/**
 * Where a candidate can be dropped, in the order the pipeline applies them.
 * `validation` runs on raw stage output; the other seven are the noise gate.
 */
export const GATE_STEPS = [
  "validation",
  "location",
  "pre-existing",
  "verification",
  "merge",
  "threshold",
  "suppression",
  "cap",
] as const;
export const GateStep = z.enum(GATE_STEPS);
export type GateStep = z.infer<typeof GateStep>;

/** Product behaviour. Changing a default here is an ask-first change. */
export const GateConfig = z.object({
  minConfidence: z.number().min(0).max(1).default(0.7),
  maxFindings: z.number().int().min(1).default(5),
  /** Hold back finder candidates that no verifier confirmed. */
  requireVerification: z.boolean().default(true),
  /**
   * Hold back findings on code the change did not touch, unless they name the
   * changed line that causes them.
   */
  holdBackPreExisting: z.boolean().default(true),
  /** Category areas that suppression can never silence. */
  criticalAreas: z.array(z.string().min(1)).default(["secret"]),
  suppressionFile: z.string().min(1).optional(),
});
export type GateConfig = z.infer<typeof GateConfig>;

export const Limits = z.object({
  maxFiles: z.number().int().min(1).default(150),
  maxChangedLines: z.number().int().min(1).default(4000),
});
export type Limits = z.infer<typeof Limits>;

export const ReviewInput = z.object({
  repoPath: z.string().min(1),
  /** Any ref; the pipeline resolves it to a commit before use. */
  base: z.string().min(1),
  head: z.string().min(1),
  /** When set, findings.json, verdict.md, report.json and trace.jsonl are written here. */
  outDir: z.string().min(1).optional(),
  gate: GateConfig.partial().optional(),
  limits: Limits.partial().optional(),
});
export type ReviewInput = z.infer<typeof ReviewInput>;

/**
 * What one stage spent on model calls. Defined here because the pipeline
 * reports it; stages fill it in and the pipeline only sums.
 */
export const UsageRecord = z
  .object({
    stage: z.string().min(1),
    tier: z.string().min(1),
    model: z.string().min(1),
    calls: z.number().int().min(0),
    /** Everything that was sent, however each token was billed. */
    inputTokens: z.number().int().min(0),
    /** The part of the input the provider read from its cache. Cheap. */
    cachedInputTokens: z.number().int().min(0),
    /**
     * The part of the input the provider stored in its cache. It costs more
     * than input that is not cached at all, so a report needs it to explain
     * the bill. Zero for records written before it was counted.
     */
    cacheWriteInputTokens: z.number().int().min(0).default(0),
    outputTokens: z.number().int().min(0),
    costUsd: z.number().min(0),
  })
  .refine((usage) => usage.cachedInputTokens + usage.cacheWriteInputTokens <= usage.inputTokens, {
    message: "cached and cache-write tokens are parts of the input and cannot exceed it",
    path: ["inputTokens"],
  });
export type UsageRecord = z.infer<typeof UsageRecord>;

export const RunStatus = z.enum(["complete", "partial", "skipped", "failed"]);
export type RunStatus = z.infer<typeof RunStatus>;

export const CommitSha = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/, {
  message: "must be a full commit hash",
});
// The id is null when the run failed before the ref could be resolved.
const ResolvedRef = z.object({ ref: z.string().min(1), sha: CommitSha.nullable() });
const Timestamp = z.iso.datetime();

export const StageReport = z.object({
  name: z.string().min(1),
  status: z.enum(["ok", "failed", "timeout", "skipped"]),
  ms: z.number().min(0),
  error: z.string().optional(),
});
export type StageReport = z.infer<typeof StageReport>;

export const RunReport = z.object({
  runId: z.string().min(1),
  status: RunStatus,
  startedAt: Timestamp,
  finishedAt: Timestamp,
  base: ResolvedRef,
  head: ResolvedRef,
  mergeBase: CommitSha.nullable(),
  /** Null until triage has run. */
  depth: z.enum(["skip", "standard", "deep"]).nullable(),
  stages: z.array(StageReport),
  files: z.object({
    reviewed: z.number().int().min(0),
    excluded: z.array(z.object({ path: z.string().min(1), reason: z.string().min(1) })),
    notReviewed: z.array(z.string().min(1)),
  }),
  usage: z.array(UsageRecord),
  /** Why the run is not `complete`. Empty for a complete run. */
  partialReasons: z.array(z.string().min(1)),
});
export type RunReport = z.infer<typeof RunReport>;

const HeldBackByStep = z.object(
  Object.fromEntries(GATE_STEPS.map((step) => [step, z.number().int().min(0)])) as Record<
    GateStep,
    z.ZodNumber
  >,
);

export const RunResult = z.object({
  runId: z.string().min(1),
  status: RunStatus,
  /** What would be posted: at most `GateConfig.maxFindings`. */
  findings: z.array(Finding),
  heldBack: z.object({ count: z.number().int().min(0), byStep: HeldBackByStep }),
  verdictMarkdown: z.string(),
  report: RunReport,
  /** What existed after each stage, so an eval can see where a bug was lost. */
  snapshots: z.object({
    candidates: z.array(Candidate),
    afterVerifier: z.array(Candidate),
    afterGate: z.array(Finding),
  }),
});
export type RunResult = z.infer<typeof RunResult>;
