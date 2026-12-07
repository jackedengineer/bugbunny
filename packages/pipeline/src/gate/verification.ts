import type { GateDecision, GateItem, StepResult } from "./types.ts";

function drop(item: GateItem, reason: string): GateDecision {
  return { candidateId: item.candidate.id, step: "verification", action: "dropped", reason };
}

/**
 * Applies the verifier's rulings.
 *
 * A refuted candidate never survives, whatever the policy. One that nobody
 * confirmed is held back by default, so nothing a finder merely asserted
 * reaches a developer. Deterministic checks are exempt: they are their own proof.
 */
export function applyVerification(
  items: readonly GateItem[],
  options: { requireVerification: boolean },
): StepResult<GateItem> {
  const kept: GateItem[] = [];
  const dropped: GateDecision[] = [];

  for (const item of items) {
    const { candidate, verdict } = item;
    if (candidate.origin === "check" || verdict?.outcome === "confirmed") {
      kept.push(item);
    } else if (verdict?.outcome === "refuted") {
      dropped.push(drop(item, `refuted by the verifier: ${verdict.reason}`));
    } else if (!options.requireVerification) {
      kept.push(item);
    } else if (verdict) {
      dropped.push(drop(item, `the verifier could not confirm it: ${verdict.reason}`));
    } else {
      dropped.push(drop(item, "no verifier confirmed it"));
    }
  }

  return { kept, dropped };
}
