import { z } from "zod";

export const Severity = z.enum(["blocker", "high", "medium", "low"]);
export type Severity = z.infer<typeof Severity>;

/** How a finding was checked before it was allowed to reach a developer. */
export const Verification = z.enum(["unverified", "code-reading", "failing-test", "runtime-probe"]);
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
 * The one shape every agent emits and every surface renders.
 *
 * The blocker rule is enforced here, not in a prompt: a blocker either carries
 * evidence or is explicitly marked unverified, so "proof with every blocker"
 * cannot silently regress.
 */
export const Finding = z
  .object({
    id: z.string().min(1),
    /** Stable across runs for the same problem; used to dedupe and to suppress. */
    fingerprint: z.string().min(1),
    severity: Severity,
    confidence: z.number().min(0).max(1),
    title: z.string().min(1).max(160),
    explanation: z.string().min(1),
    location: Location,
    /** Which agent or check produced it, e.g. "finder:access-control". */
    source: z.string().min(1),
    verifiedBy: Verification,
    evidence: z.array(Evidence),
    fixPrompt: z.string().min(1).optional(),
  })
  .refine(
    (f) => f.severity !== "blocker" || f.verifiedBy === "unverified" || f.evidence.length > 0,
    { message: "a verified blocker must carry evidence", path: ["evidence"] },
  );
export type Finding = z.infer<typeof Finding>;
