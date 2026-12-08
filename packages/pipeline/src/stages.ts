import type { Candidate, UsageRecord, VerifierVerdict } from "@bugbunny/shared";
import type { ChangeSet } from "./diff/change-set.ts";
import type { Runtime } from "./runtime/types.ts";
import type { TraceWriter } from "./trace/writer.ts";

/**
 * The seams other modules plug into. The pipeline runs with none of these
 * supplied; `review-agents` provides model-driven finders and a verifier.
 */

export type Depth = "skip" | "standard" | "deep";

/** What triage is given: everything a stage gets, except the depth it is about to decide. */
export interface TriageContext {
  /** Read-only access to the repository at the commit under review. */
  runtime: Runtime;
  changeSet: ChangeSet;
  trace: TraceWriter;
  /** Stages must stop when this fires. */
  signal: AbortSignal;
}

/** What every check, finder and verifier is given. */
export interface StageContext extends TriageContext {
  depth: Exclude<Depth, "skip">;
}

export interface TriageStage {
  decide(ctx: TriageContext): Promise<{ depth: Depth; reason: string }>;
}

/** A deterministic check. Its findings need no verifier. */
export interface Check {
  name: string;
  run(ctx: StageContext): Promise<{ candidates: unknown[] }>;
}

/**
 * Proposes problems. Output is `unknown[]` on purpose: the pipeline parses
 * every candidate, so malformed model output never reaches the gate.
 */
export interface Finder {
  name: string;
  find(ctx: StageContext): Promise<{ candidates: unknown[]; usage?: UsageRecord[] }>;
}

/** Rules on candidates with a fresh context. It never sees a finder's reasoning. */
export interface Verifier {
  verify(
    candidates: Candidate[],
    ctx: StageContext,
  ): Promise<{ verdicts: VerifierVerdict[]; usage?: UsageRecord[] }>;
}

export interface Stages {
  triage: TriageStage;
  checks: Check[];
  finders: Finder[];
  verifier: Verifier | null;
}
