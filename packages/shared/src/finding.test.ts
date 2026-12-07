import { describe, expect, it } from "vitest";
import { Candidate, Category, Finding, VerifierVerdict } from "./finding.ts";

const finding = {
  id: "f_1",
  fingerprint: "9f2c1a",
  category: "authz/missing-ownership-check",
  severity: "high",
  confidence: 0.9,
  title: "Any signed-in user can read another user's invoices",
  explanation:
    "The handler loads the invoice by id and never compares its owner to the session user.",
  location: { path: "app/api/invoices/[id]/route.ts", line: 18 },
  sources: ["finder:access-control"],
  verifiedBy: "code-reading",
  evidence: [],
} as const;

const candidate = {
  id: "c_1",
  origin: "finder",
  source: "finder:access-control",
  category: "authz/missing-ownership-check",
  severity: "high",
  confidence: 0.9,
  title: "Any signed-in user can read another user's invoices",
  explanation: "The handler never compares the invoice owner to the session user.",
  location: { path: "app/api/invoices/[id]/route.ts", line: 18 },
} as const;

describe("Category", () => {
  it("accepts an area and a kind in kebab-case", () => {
    expect(Category.safeParse("secret/aws-access-key").success).toBe(true);
  });

  it("rejects a category with no area", () => {
    expect(Category.safeParse("missing-ownership-check").success).toBe(false);
  });

  it("rejects uppercase and spaces", () => {
    expect(Category.safeParse("Authz/Missing Check").success).toBe(false);
  });
});

describe("Candidate contract", () => {
  it("accepts a well-formed candidate and defaults evidence to empty", () => {
    const parsed = Candidate.parse(candidate);
    expect(parsed.evidence).toEqual([]);
  });

  it("accepts a candidate that names the changed line causing it", () => {
    const parsed = Candidate.parse({ ...candidate, causedBy: { path: "src/auth.ts", line: 12 } });
    expect(parsed.causedBy).toEqual({ path: "src/auth.ts", line: 12 });
  });

  it("rejects an origin other than check or finder", () => {
    expect(Candidate.safeParse({ ...candidate, origin: "human" }).success).toBe(false);
  });

  it("rejects a candidate with no location", () => {
    const { location: _location, ...rest } = candidate;
    expect(Candidate.safeParse(rest).success).toBe(false);
  });
});

describe("VerifierVerdict contract", () => {
  it("accepts a refutation with a reason", () => {
    const verdict = {
      candidateId: "c_1",
      outcome: "refuted",
      confidence: 0.8,
      reason: "The middleware already checks ownership before this handler runs.",
    };
    expect(VerifierVerdict.safeParse(verdict).success).toBe(true);
  });

  it("rejects an outcome outside confirmed, refuted, unverified", () => {
    const verdict = { candidateId: "c_1", outcome: "maybe", confidence: 0.5, reason: "unsure" };
    expect(VerifierVerdict.safeParse(verdict).success).toBe(false);
  });
});

describe("Finding contract", () => {
  it("accepts a well-formed finding", () => {
    expect(Finding.safeParse(finding).success).toBe(true);
  });

  it("carries the cause of a finding on untouched code", () => {
    const parsed = Finding.parse({ ...finding, causedBy: { path: "src/auth.ts", line: 12 } });
    expect(parsed.causedBy).toEqual({ path: "src/auth.ts", line: 12 });
  });

  it("rejects a finding with no source", () => {
    expect(Finding.safeParse({ ...finding, sources: [] }).success).toBe(false);
  });

  it("accepts a finding verified by a deterministic check", () => {
    const result = Finding.safeParse({ ...finding, verifiedBy: "deterministic-check" });
    expect(result.success).toBe(true);
  });

  it("rejects a verified blocker that carries no evidence", () => {
    const result = Finding.safeParse({
      ...finding,
      severity: "blocker",
      verifiedBy: "runtime-probe",
    });
    expect(result.success).toBe(false);
  });

  it("accepts a blocker that is explicitly unverified", () => {
    const result = Finding.safeParse({ ...finding, severity: "blocker", verifiedBy: "unverified" });
    expect(result.success).toBe(true);
  });

  it("accepts a verified blocker with evidence", () => {
    const result = Finding.safeParse({
      ...finding,
      severity: "blocker",
      verifiedBy: "runtime-probe",
      evidence: [{ kind: "trace", summary: "User B fetched user A's invoice (HTTP 200)" }],
    });
    expect(result.success).toBe(true);
  });

  it("rejects a line range that ends before it starts", () => {
    const result = Finding.safeParse({ ...finding, location: { ...finding.location, endLine: 3 } });
    expect(result.success).toBe(false);
  });

  it("rejects confidence outside 0..1", () => {
    expect(Finding.safeParse({ ...finding, confidence: 1.2 }).success).toBe(false);
  });
});
