import { describe, expect, it } from "vitest";
import { Finding } from "./finding.ts";

const base = {
  id: "f_1",
  fingerprint: "authz:invoices/[id]:GET",
  severity: "high",
  confidence: 0.9,
  title: "Any signed-in user can read another user's invoices",
  explanation:
    "The handler loads the invoice by id and never compares its owner to the session user.",
  location: { path: "app/api/invoices/[id]/route.ts", line: 18 },
  source: "finder:access-control",
  verifiedBy: "code-reading",
  evidence: [],
} as const;

describe("Finding contract", () => {
  it("accepts a well-formed finding", () => {
    expect(Finding.safeParse(base).success).toBe(true);
  });

  it("rejects a verified blocker that carries no evidence", () => {
    const result = Finding.safeParse({ ...base, severity: "blocker", verifiedBy: "runtime-probe" });
    expect(result.success).toBe(false);
  });

  it("accepts a blocker that is explicitly unverified", () => {
    const result = Finding.safeParse({ ...base, severity: "blocker", verifiedBy: "unverified" });
    expect(result.success).toBe(true);
  });

  it("accepts a verified blocker with evidence", () => {
    const result = Finding.safeParse({
      ...base,
      severity: "blocker",
      verifiedBy: "runtime-probe",
      evidence: [{ kind: "trace", summary: "User B fetched user A's invoice (HTTP 200)" }],
    });
    expect(result.success).toBe(true);
  });

  it("rejects a line range that ends before it starts", () => {
    const result = Finding.safeParse({ ...base, location: { ...base.location, endLine: 3 } });
    expect(result.success).toBe(false);
  });

  it("rejects confidence outside 0..1", () => {
    expect(Finding.safeParse({ ...base, confidence: 1.2 }).success).toBe(false);
  });
});
