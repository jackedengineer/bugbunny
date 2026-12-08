import type { Candidate, UsageRecord, VerifierVerdict } from "@bugbunny/shared";
import type { Check, Finder, Verifier } from "../stages.ts";

/**
 * Stand-ins for the model-driven stages, so the pipeline, and the modules that
 * build on it, can be tested without a model.
 */

export function stubCheck(name: string, candidates: unknown[]): Check {
  return { name, run: async () => ({ candidates }) };
}

export function stubFinder(name: string, candidates: unknown[], usage?: UsageRecord[]): Finder {
  return {
    name,
    find: async () => (usage ? { candidates, usage } : { candidates }),
  };
}

export function failingFinder(name: string, message: string): Finder {
  return {
    name,
    find: async () => {
      throw new Error(message);
    },
  };
}

/** A finder that never returns. It records whether it was told to stop. */
export function hangingFinder(name: string): Finder & { wasToldToStop(): boolean } {
  let toldToStop = false;
  return {
    name,
    find: (ctx) =>
      new Promise(() => {
        ctx.signal.addEventListener("abort", () => {
          toldToStop = true;
        });
      }),
    wasToldToStop: () => toldToStop,
  };
}

/**
 * A verifier that rules on each candidate with the given function, and records
 * which candidates it was asked about.
 */
export function stubVerifier(
  rule: (candidate: Candidate) => Pick<VerifierVerdict, "outcome"> & Partial<VerifierVerdict>,
  usage?: UsageRecord[],
): Verifier & { asked(): Candidate[] } {
  const asked: Candidate[] = [];
  return {
    verify: async (candidates) => {
      asked.push(...candidates);
      const verdicts = candidates.map((candidate) => ({
        candidateId: candidate.id,
        confidence: 0.9,
        reason: "Ruled on by the stub verifier.",
        method: "code-reading" as const,
        evidence: [],
        ...rule(candidate),
      }));
      return usage ? { verdicts, usage } : { verdicts };
    },
    asked: () => asked,
  };
}
