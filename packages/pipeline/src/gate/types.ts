import type { Candidate, GateStep, VerifierVerdict } from "@bugbunny/shared";

/** A candidate on its way through the gate, with what earlier steps learned about it. */
export interface GateItem {
  candidate: Candidate;
  /** The cited lines at the head commit, read once by the location check. */
  citedText: string;
  verdict?: VerifierVerdict;
}

/**
 * What one step decided about one candidate. Every candidate that does not
 * reach the developer has exactly one of these saying which step stopped it
 * and why, which is what makes the gate explainable from the trace.
 */
export interface GateDecision {
  candidateId: string;
  step: GateStep;
  action: "kept" | "dropped" | "merged";
  reason: string;
  /** For a merge: the candidate this one was folded into. */
  mergedInto?: string;
}

/** Every step has this shape: what goes on, and what stopped here. */
export interface StepResult<T> {
  kept: T[];
  dropped: GateDecision[];
}
