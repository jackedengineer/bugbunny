import type { Finding, Severity } from "@bugbunny/shared";
import type { StepResult } from "./types.ts";

const SEVERITY_RANK: Record<Severity, number> = { blocker: 0, high: 1, medium: 2, low: 3 };

/** Most severe first, then most confident. Path and line break ties, so the order never depends on input order. */
function byImportance(a: Finding, b: Finding): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    b.confidence - a.confidence ||
    (a.location.path < b.location.path ? -1 : a.location.path > b.location.path ? 1 : 0) ||
    a.location.line - b.location.line
  );
}

/**
 * Keeps the few findings most worth a developer's attention.
 *
 * The cap is what keeps the verdict short enough to be read. What falls below
 * it is not lost: it is counted, and the trace says where each one ranked.
 */
export function applyCap(findings: readonly Finding[], maxFindings: number): StepResult<Finding> {
  const ranked = [...findings].sort(byImportance);
  return {
    kept: ranked.slice(0, maxFindings),
    dropped: ranked.slice(maxFindings).map((finding, index) => ({
      candidateId: finding.id,
      step: "cap",
      action: "dropped",
      reason: `ranked ${maxFindings + index + 1} of ${ranked.length}, below the cap of ${maxFindings}`,
    })),
  };
}
