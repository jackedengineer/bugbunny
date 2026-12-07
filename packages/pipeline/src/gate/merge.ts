import { type Evidence, Finding, type Severity, type Verification } from "@bugbunny/shared";
import { fingerprint } from "./fingerprint.ts";
import type { GateDecision, GateItem, StepResult } from "./types.ts";

const SEVERITY_RANK: Record<Severity, number> = { blocker: 0, high: 1, medium: 2, low: 3 };

/** Higher is stronger proof. */
const VERIFICATION_STRENGTH: Record<Verification, number> = {
  unverified: 0,
  "code-reading": 1,
  "deterministic-check": 2,
  "failing-test": 3,
  "runtime-probe": 4,
};

/** One candidate, with everything a finding needs worked out. */
interface Draft {
  item: GateItem;
  fingerprint: string;
  confidence: number;
  verifiedBy: Verification;
  evidence: Evidence[];
}

function draft(item: GateItem): Draft {
  const { candidate, verdict } = item;
  const confirmed = verdict?.outcome === "confirmed" ? verdict : undefined;
  const evidence = [...candidate.evidence];
  let verifiedBy: Verification = "unverified";

  if (candidate.origin === "check") {
    verifiedBy = "deterministic-check";
    if (evidence.length === 0) {
      evidence.push({ kind: "code-path", summary: `Matched by ${candidate.source}.` });
    }
  } else if (confirmed) {
    verifiedBy = confirmed.method;
    // A verifier that confirmed by reading the code has its reasoning as its
    // evidence, so a verified finding never arrives with nothing to show.
    evidence.push(
      ...(confirmed.evidence.length > 0
        ? confirmed.evidence
        : [{ kind: "code-path" as const, summary: confirmed.reason }]),
    );
  }

  return {
    item,
    fingerprint: fingerprint(
      {
        category: candidate.category,
        path: candidate.location.path,
        line: candidate.location.line,
      },
      item.citedText,
    ),
    // A finder's confidence in its own claim says little. Once a verifier has
    // confirmed it, the verifier's confidence is the one that counts.
    confidence: confirmed ? confirmed.confidence : candidate.confidence,
    verifiedBy,
    evidence,
  };
}

function sameProblem(a: Draft, b: Draft): boolean {
  if (a.fingerprint === b.fingerprint) return true;
  const first = a.item.candidate;
  const second = b.item.candidate;
  if (first.category !== second.category || first.location.path !== second.location.path) {
    return false;
  }
  const firstEnd = first.location.endLine ?? first.location.line;
  const secondEnd = second.location.endLine ?? second.location.line;
  return first.location.line <= secondEnd && second.location.line <= firstEnd;
}

/** The member that best represents the group: most severe, then most confident, then first. */
function primaryOf(group: readonly Draft[]): Draft {
  return group.reduce((best, current) => {
    const severity =
      SEVERITY_RANK[current.item.candidate.severity] - SEVERITY_RANK[best.item.candidate.severity];
    if (severity !== 0) return severity < 0 ? current : best;
    return current.confidence > best.confidence ? current : best;
  });
}

function uniqueEvidence(entries: readonly Evidence[]): Evidence[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const key = `${entry.kind}\n${entry.summary}\n${entry.url ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Turns candidates into findings, folding together those that report the same
 * problem: the same fingerprint, or the same kind of problem on overlapping
 * lines of one file. Two finders noticing one bug should produce one finding
 * that names both, not two comments.
 */
export function mergeCandidates(items: readonly GateItem[]): StepResult<Finding> {
  const groups: Draft[][] = [];
  for (const current of items.map(draft)) {
    const matching = groups.filter((group) => group.some((member) => sameProblem(member, current)));
    const [home, ...others] = matching;
    if (!home) {
      groups.push([current]);
      continue;
    }
    // A candidate that overlaps two groups joins them into one.
    for (const other of others) {
      home.push(...other);
      groups.splice(groups.indexOf(other), 1);
    }
    home.push(current);
  }

  const kept: Finding[] = [];
  const dropped: GateDecision[] = [];

  for (const group of groups) {
    const primary = primaryOf(group);
    const { candidate } = primary.item;
    const strongest = group.reduce((best, member) =>
      VERIFICATION_STRENGTH[member.verifiedBy] > VERIFICATION_STRENGTH[best.verifiedBy]
        ? member
        : best,
    );

    kept.push(
      Finding.parse({
        id: candidate.id,
        fingerprint: primary.fingerprint,
        category: candidate.category,
        severity: candidate.severity,
        confidence: Math.max(...group.map((member) => member.confidence)),
        title: candidate.title,
        explanation: candidate.explanation,
        location: candidate.location,
        ...(candidate.causedBy ? { causedBy: candidate.causedBy } : {}),
        sources: [...new Set(group.map((member) => member.item.candidate.source))],
        verifiedBy: strongest.verifiedBy,
        evidence: uniqueEvidence(group.flatMap((member) => member.evidence)),
        ...(candidate.fixPrompt ? { fixPrompt: candidate.fixPrompt } : {}),
      }),
    );

    for (const member of group) {
      if (member === primary) continue;
      dropped.push({
        candidateId: member.item.candidate.id,
        step: "merge",
        action: "merged",
        reason: `reports the same problem as ${candidate.id}`,
        mergedInto: candidate.id,
      });
    }
  }

  return { kept, dropped };
}
