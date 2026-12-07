import type { Finding } from "@bugbunny/shared";
import type { GateDecision, StepResult } from "./types.ts";

/**
 * Drops findings below the confidence floor.
 * Deterministic checks are exempt: a pattern match is not a guess.
 */
export function applyThreshold(
  findings: readonly Finding[],
  minConfidence: number,
): StepResult<Finding> {
  const kept: Finding[] = [];
  const dropped: GateDecision[] = [];

  for (const finding of findings) {
    if (finding.verifiedBy === "deterministic-check" || finding.confidence >= minConfidence) {
      kept.push(finding);
    } else {
      dropped.push({
        candidateId: finding.id,
        step: "threshold",
        action: "dropped",
        reason: `confidence ${finding.confidence} is below the floor of ${minConfidence}`,
      });
    }
  }

  return { kept, dropped };
}
