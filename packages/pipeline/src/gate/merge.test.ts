import { type Candidate, Finding, type VerifierVerdict } from "@bugbunny/shared";
import { describe, expect, it } from "vitest";
import { fingerprint } from "./fingerprint.ts";
import { mergeCandidates } from "./merge.ts";
import type { GateItem } from "./types.ts";

function item(id: string, overrides: Partial<Candidate> = {}, citedText = "if (user) {"): GateItem {
  return {
    candidate: {
      id,
      origin: "finder",
      source: "finder:access-control",
      category: "authz/missing-ownership-check",
      severity: "high",
      confidence: 0.6,
      title: `Problem ${id}`,
      explanation: `Explanation ${id}`,
      location: { path: "src/a.ts", line: 10 },
      evidence: [],
      ...overrides,
    },
    citedText,
  };
}

function confirmed(candidateId: string, overrides: Partial<VerifierVerdict> = {}): VerifierVerdict {
  return {
    candidateId,
    outcome: "confirmed",
    confidence: 0.95,
    reason: "The handler reaches the query with no ownership comparison.",
    method: "code-reading",
    evidence: [],
    ...overrides,
  };
}

describe("fingerprint", () => {
  const base = { category: "authz/missing-ownership-check", path: "src/a.ts", line: 10 };

  it("is the same wherever in the file the cited text sits", () => {
    expect(fingerprint({ ...base, line: 10 }, "if (user) {")).toBe(
      fingerprint({ ...base, line: 250 }, "if (user) {"),
    );
  });

  it("ignores differences in whitespace", () => {
    expect(fingerprint(base, "if (user) {")).toBe(fingerprint(base, "\t  if  (user)   {  \n"));
  });

  it.each([
    ["category", { ...base, category: "authz/other" }, "if (user) {"],
    ["path", { ...base, path: "src/b.ts" }, "if (user) {"],
    ["cited text", base, "if (admin) {"],
  ])("changes when the %s changes", (_label, key, text) => {
    expect(fingerprint(key, text)).not.toBe(fingerprint(base, "if (user) {"));
  });

  it("falls back to the line number when there is no cited text to compare", () => {
    expect(fingerprint({ ...base, line: 10 }, "")).not.toBe(fingerprint({ ...base, line: 11 }, ""));
  });

  it("is sixteen hexadecimal characters", () => {
    expect(fingerprint(base, "if (user) {")).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("mergeCandidates", () => {
  it("turns a lone unverified candidate into a finding with one source", () => {
    const { kept, dropped } = mergeCandidates([item("c_1")]);

    expect(dropped).toEqual([]);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      id: "c_1",
      sources: ["finder:access-control"],
      verifiedBy: "unverified",
      confidence: 0.6,
      evidence: [],
    });
    expect(kept[0]?.fingerprint).toMatch(/^[0-9a-f]{16}$/);
  });

  it("takes confidence, method and evidence from a confirming verdict", () => {
    const confirmedItem = { ...item("c_1"), verdict: confirmed("c_1", { method: "failing-test" }) };

    const [finding] = mergeCandidates([confirmedItem]).kept;

    expect(finding).toMatchObject({ verifiedBy: "failing-test", confidence: 0.95 });
    expect(finding?.evidence).toEqual([
      { kind: "code-path", summary: "The handler reaches the query with no ownership comparison." },
    ]);
  });

  it("marks a check's finding as verified by a deterministic check, with evidence", () => {
    const check = item("c_1", {
      origin: "check",
      source: "check:secret-scan",
      severity: "blocker",
    });

    const [finding] = mergeCandidates([check]).kept;

    expect(finding).toMatchObject({ verifiedBy: "deterministic-check", severity: "blocker" });
    expect(finding?.evidence).toHaveLength(1);
  });

  it("merges two candidates with the same fingerprint into one finding", () => {
    const first = item("c_1", { severity: "medium", confidence: 0.5 });
    const second = item("c_2", { source: "finder:correctness", severity: "high", confidence: 0.8 });

    const { kept, dropped } = mergeCandidates([first, second]);

    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      id: "c_2",
      severity: "high",
      confidence: 0.8,
      title: "Problem c_2",
      sources: ["finder:access-control", "finder:correctness"],
    });
    expect(dropped).toEqual([
      {
        candidateId: "c_1",
        step: "merge",
        action: "merged",
        reason: "reports the same problem as c_2",
        mergedInto: "c_2",
      },
    ]);
  });

  it("merges candidates of one category whose lines overlap, even when their text differs", () => {
    const first = item(
      "c_1",
      { location: { path: "src/a.ts", line: 10, endLine: 14 } },
      "lines 10-14",
    );
    const second = item(
      "c_2",
      { location: { path: "src/a.ts", line: 13, endLine: 20 } },
      "lines 13-20",
    );

    expect(mergeCandidates([first, second]).kept).toHaveLength(1);
  });

  it("merges a chain of overlapping candidates into one finding", () => {
    const chain = [
      item("c_1", { location: { path: "src/a.ts", line: 1, endLine: 5 } }, "a"),
      item("c_2", { location: { path: "src/a.ts", line: 4, endLine: 8 } }, "b"),
      item("c_3", { location: { path: "src/a.ts", line: 7, endLine: 10 } }, "c"),
    ];

    const { kept, dropped } = mergeCandidates(chain);

    expect(kept).toHaveLength(1);
    expect(dropped.map((decision) => decision.candidateId)).toEqual(["c_2", "c_3"]);
  });

  it("joins two separate groups when a later candidate overlaps both", () => {
    const bridged = [
      item("c_1", { location: { path: "src/a.ts", line: 1, endLine: 5 } }, "a"),
      item("c_2", { location: { path: "src/a.ts", line: 7, endLine: 10 } }, "c"),
      // Overlaps c_1 at lines 4 to 5 and c_2 at lines 7 to 8.
      item("c_3", { location: { path: "src/a.ts", line: 4, endLine: 8 } }, "b"),
    ];

    const { kept, dropped } = mergeCandidates(bridged);

    expect(kept).toHaveLength(1);
    expect(dropped.map((decision) => decision.candidateId).sort()).toEqual(["c_2", "c_3"]);
    expect(dropped.every((decision) => decision.mergedInto === "c_1")).toBe(true);
  });

  it.each([
    ["a different category", { category: "correctness/null-dereference" }, "if (user) {"],
    ["lines that do not overlap", { location: { path: "src/a.ts", line: 90 } }, "elsewhere"],
    ["a different file", { location: { path: "src/b.ts", line: 10 } }, "if (user) {"],
  ])("does not merge a candidate with %s", (_label, overrides, text) => {
    const { kept, dropped } = mergeCandidates([item("c_1"), item("c_2", overrides, text)]);

    expect(kept).toHaveLength(2);
    expect(dropped).toEqual([]);
  });

  it("keeps the strongest verification and each piece of evidence once", () => {
    const evidence = [{ kind: "trace" as const, summary: "User B read user A's invoice" }];
    const probed = {
      ...item("c_1", { evidence }),
      verdict: confirmed("c_1", { method: "runtime-probe", evidence }),
    };
    const read = { ...item("c_2"), verdict: confirmed("c_2") };

    const [finding] = mergeCandidates([read, probed]).kept;

    expect(finding?.verifiedBy).toBe("runtime-probe");
    expect(finding?.evidence.filter((entry) => entry.kind === "trace")).toHaveLength(1);
  });

  it("carries the stated cause of a finding on untouched code", () => {
    const caller = item("c_1", { causedBy: { path: "src/auth.ts", line: 12 } });

    expect(mergeCandidates([caller]).kept[0]?.causedBy).toEqual({ path: "src/auth.ts", line: 12 });
  });

  it("always produces findings that satisfy the contract, including the blocker rule", () => {
    const blocker = { ...item("c_1", { severity: "blocker" }), verdict: confirmed("c_1") };

    const [finding] = mergeCandidates([blocker]).kept;

    expect(Finding.safeParse(finding).success).toBe(true);
    expect(finding?.evidence.length).toBeGreaterThan(0);
  });

  it("returns findings in the order their problems first appeared", () => {
    const { kept } = mergeCandidates([
      item("c_1", { location: { path: "src/z.ts", line: 1 } }, "z"),
      item("c_2", { location: { path: "src/a.ts", line: 1 } }, "a"),
    ]);

    expect(kept.map((finding) => finding.location.path)).toEqual(["src/z.ts", "src/a.ts"]);
  });
});
