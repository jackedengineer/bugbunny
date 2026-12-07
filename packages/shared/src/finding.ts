import { z } from "zod";

export const Severity = z.enum(["blocker", "high", "medium", "low"]);
export type Severity = z.infer<typeof Severity>;

/**
 * What kind of problem this is, as `area/kind`, e.g. `authz/missing-ownership-check`.
 * The area is what suppression and the critical list match on, so it is required.
 */
export const Category = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)+$/, {
  message: "category must be area/kind in lowercase kebab-case",
});
export type Category = z.infer<typeof Category>;

/** How a finding was checked before it was allowed to reach a developer. */
export const Verification = z.enum([
  "unverified",
  "deterministic-check",
  "code-reading",
  "failing-test",
  "runtime-probe",
]);
export type Verification = z.infer<typeof Verification>;

export const Evidence = z.object({
  kind: z.enum(["code-path", "test", "trace", "video", "screenshot", "log"]),
  summary: z.string().min(1),
  url: z.string().min(1).optional(),
});
export type Evidence = z.infer<typeof Evidence>;

export const Location = z
  .object({
    path: z.string().min(1),
    line: z.number().int().positive(),
    endLine: z.number().int().positive().optional(),
  })
  .refine((loc) => loc.endLine === undefined || loc.endLine >= loc.line, {
    message: "endLine must not be before line",
    path: ["endLine"],
  });
export type Location = z.infer<typeof Location>;

/**
 * A problem proposed by a check or a finder, before the gate has decided anything.
 * The pipeline assigns `id` and `source`; everything else comes from the stage.
 */
export const Candidate = z.object({
  id: z.string().min(1),
  /** A check is deterministic and needs no verifier; a finder's claim does. */
  origin: z.enum(["check", "finder"]),
  /** Which check or finder produced it, e.g. "finder:access-control". */
  source: z.string().min(1),
  category: Category,
  severity: Severity,
  confidence: z.number().min(0).max(1),
  title: z.string().min(1).max(160),
  explanation: z.string().min(1),
  location: Location,
  /**
   * The changed line that causes this problem, for a problem that itself sits
   * on a line the change did not touch. Without it, such a candidate is held
   * back as pre-existing.
   */
  causedBy: Location.optional(),
  evidence: z.array(Evidence).default([]),
  fixPrompt: z.string().min(1).optional(),
});
export type Candidate = z.infer<typeof Candidate>;

/** The verifier's ruling on one candidate. */
export const VerifierVerdict = z.object({
  candidateId: z.string().min(1),
  outcome: z.enum(["confirmed", "refuted", "unverified"]),
  confidence: z.number().min(0).max(1),
  reason: z.string().min(1),
  /** How a confirmation was reached. Ignored for other outcomes. */
  method: z.enum(["code-reading", "failing-test", "runtime-probe"]).default("code-reading"),
  evidence: z.array(Evidence).default([]),
});
export type VerifierVerdict = z.infer<typeof VerifierVerdict>;

/**
 * The one shape every surface renders: a candidate that survived the gate.
 *
 * The blocker rule is enforced here, not in a prompt: a blocker either carries
 * evidence or is explicitly marked unverified, so "proof with every blocker"
 * cannot silently regress.
 */
export const Finding = z
  .object({
    id: z.string().min(1),
    /** Stable across pushes for the same problem; used to merge and to suppress. */
    fingerprint: z.string().min(1),
    category: Category,
    severity: Severity,
    confidence: z.number().min(0).max(1),
    title: z.string().min(1).max(160),
    explanation: z.string().min(1),
    location: Location,
    /** The changed line that causes it, when the finding is on untouched code. */
    causedBy: Location.optional(),
    /** Every check or finder that reported it; more than one after a merge. */
    sources: z.array(z.string().min(1)).min(1),
    verifiedBy: Verification,
    evidence: z.array(Evidence),
    fixPrompt: z.string().min(1).optional(),
  })
  .refine(
    (f) => f.severity !== "blocker" || f.verifiedBy === "unverified" || f.evidence.length > 0,
    { message: "a verified blocker must carry evidence", path: ["evidence"] },
  );
export type Finding = z.infer<typeof Finding>;
