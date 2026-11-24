import type { Candidate, UsageRecord, VerifierVerdict } from "@review-qa/shared";
import type { TraceWriter } from "./trace/writer.ts";

/**
 * The seams other modules plug into. The pipeline runs with none of these
 * supplied; `review-agents` provides model-driven finders and a verifier.
 */

/** What every stage is given. Stages must stop when `signal` fires. */
export interface StageContext {
  trace: TraceWriter;
  signal: AbortSignal;
}

export type Depth = "skip" | "standard" | "deep";

export interface TriageStage {
  decide(ctx: StageContext): Promise<{ depth: Depth; reason: string }>;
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
