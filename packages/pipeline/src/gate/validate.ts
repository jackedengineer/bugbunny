import { Candidate } from "@bugbunny/shared";
import { validatePath } from "../runtime/path.ts";

/** What one check or finder returned, exactly as it returned it. */
export interface StageOutput {
  source: string;
  origin: "check" | "finder";
  candidates: unknown[];
}

export interface Rejected {
  source: string;
  reason: string;
}

// The pipeline assigns these three. A stage's own values are discarded, so a
// finder cannot pass itself off as a deterministic check.
const StageCandidate = Candidate.omit({ id: true, source: true, origin: true });

/**
 * Turns raw stage output into candidates.
 *
 * Stage output is untrusted: a model can return anything. Whatever does not
 * match the contract is rejected with a reason and counted; everything else
 * continues. Nothing downstream ever sees an unparsed value.
 */
export function validateCandidates(
  outputs: readonly StageOutput[],
  nextId: () => string,
): { candidates: Candidate[]; rejected: Rejected[] } {
  const candidates: Candidate[] = [];
  const rejected: Rejected[] = [];

  for (const output of outputs) {
    for (const raw of output.candidates) {
      const parsed = StageCandidate.safeParse(raw);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const field = issue?.path.join(".") || "candidate";
        rejected.push({ source: output.source, reason: `${field}: ${issue?.message}` });
        continue;
      }
      const path = validatePath(parsed.data.location.path);
      if (!path.ok) {
        rejected.push({ source: output.source, reason: `location.path: ${path.message}` });
        continue;
      }
      let causedBy = parsed.data.causedBy;
      if (causedBy) {
        const causePath = validatePath(causedBy.path);
        if (!causePath.ok) {
          rejected.push({ source: output.source, reason: `causedBy.path: ${causePath.message}` });
          continue;
        }
        causedBy = { ...causedBy, path: causePath.path };
      }
      candidates.push({
        ...parsed.data,
        location: { ...parsed.data.location, path: path.path },
        ...(causedBy ? { causedBy } : {}),
        id: nextId(),
        source: output.source,
        origin: output.origin,
      });
    }
  }
  return { candidates, rejected };
}
