import {
  type Candidate,
  type Finding,
  GATE_STEPS,
  type GateConfig,
  type GateStep,
  type VerifierVerdict,
} from "@bugbunny/shared";
import type { ChangeSet } from "../diff/change-set.ts";
import type { Runtime } from "../runtime/types.ts";
import { applyCap } from "./cap.ts";
import { checkLocations } from "./location.ts";
import { mergeCandidates } from "./merge.ts";
import { checkPreExisting } from "./pre-existing.ts";
import { applySuppression, type SuppressionStore } from "./suppression.ts";
import { applyThreshold } from "./threshold.ts";
import type { GateDecision, GateItem } from "./types.ts";
import { type Rejected, type StageOutput, validateCandidates } from "./validate.ts";
import { applyVerification } from "./verification.ts";

/**
 * The noise gate: everything between "a stage proposed this" and "a developer
 * sees this".
 *
 * It runs in two halves around the verifier. The intake half needs no model
 * and removes what could never be posted, so the verifier is only ever asked
 * about candidates that are still in the running. The deciding half applies
 * the verifier's rulings and narrows what is left to a handful.
 */

/** Steps that run before the verifier, in order. */
const INTAKE_STEPS = ["location", "pre-existing"] as const;
/** Steps that run after the verifier, in order. */
const DECIDING_STEPS = ["verification", "merge", "threshold", "suppression", "cap"] as const;

/** The order every candidate meets the steps in. Validation comes before all of them. */
export const GATE_ORDER: readonly GateStep[] = [...INTAKE_STEPS, ...DECIDING_STEPS];

export interface IntakeResult {
  /** Every candidate that matched the contract, before any gate step. */
  candidates: Candidate[];
  /** The candidates still in the running: what the verifier should be asked about. */
  items: GateItem[];
  rejected: Rejected[];
  decisions: GateDecision[];
}

export async function gateIntake(input: {
  outputs: readonly StageOutput[];
  runtime: Pick<Runtime, "readFile">;
  changeSet: ChangeSet;
  config: GateConfig;
  nextId: () => string;
}): Promise<IntakeResult> {
  const { candidates, rejected } = validateCandidates(input.outputs, input.nextId);
  const located = await checkLocations(candidates, input.runtime);
  const inChange = checkPreExisting(located.kept, input.changeSet, {
    enabled: input.config.holdBackPreExisting,
  });

  return {
    candidates,
    items: inChange.kept,
    rejected,
    decisions: [...located.dropped, ...inChange.dropped],
  };
}

export interface DecideResult {
  /** What would be posted. */
  findings: Finding[];
  /** The candidates the verification step let through. */
  afterVerifier: Candidate[];
  decisions: GateDecision[];
}

/** One ruling per candidate. If there are several, a refutation outranks a confirmation. */
function rulingsById(verdicts: readonly VerifierVerdict[]): Map<string, VerifierVerdict> {
  const strength = { refuted: 2, confirmed: 1, unverified: 0 };
  const rulings = new Map<string, VerifierVerdict>();
  for (const verdict of verdicts) {
    const existing = rulings.get(verdict.candidateId);
    if (!existing || strength[verdict.outcome] > strength[existing.outcome]) {
      rulings.set(verdict.candidateId, verdict);
    }
  }
  return rulings;
}

export function gateDecide(input: {
  items: readonly GateItem[];
  verdicts: readonly VerifierVerdict[];
  config: GateConfig;
  store: SuppressionStore;
}): DecideResult {
  const { config } = input;
  const rulings = rulingsById(input.verdicts);
  const ruled = input.items.map((item) => {
    const verdict = rulings.get(item.candidate.id);
    return verdict ? { ...item, verdict } : item;
  });

  const verified = applyVerification(ruled, { requireVerification: config.requireVerification });
  const merged = mergeCandidates(verified.kept);
  const confident = applyThreshold(merged.kept, config.minConfidence);
  const unsuppressed = applySuppression(confident.kept, input.store, config.criticalAreas);
  const capped = applyCap(unsuppressed.kept, config.maxFindings);

  return {
    findings: capped.kept,
    afterVerifier: verified.kept.map((item) => item.candidate),
    decisions: [
      ...verified.dropped,
      ...merged.dropped,
      ...confident.dropped,
      ...unsuppressed.dropped,
      ...capped.dropped,
      ...capped.kept.map((finding) => ({
        candidateId: finding.id,
        step: "cap" as const,
        action: "kept" as const,
        reason: "posted",
      })),
    ],
  };
}

/** How many candidates were held back, in total and at each step. */
export function tally(
  rejectedAtValidation: number,
  decisions: readonly GateDecision[],
): { count: number; byStep: Record<GateStep, number> } {
  const byStep = Object.fromEntries(GATE_STEPS.map((step) => [step, 0])) as Record<
    GateStep,
    number
  >;
  byStep.validation = rejectedAtValidation;
  for (const decision of decisions) {
    if (decision.action !== "kept") byStep[decision.step]++;
  }
  return { count: Object.values(byStep).reduce((sum, n) => sum + n, 0), byStep };
}
