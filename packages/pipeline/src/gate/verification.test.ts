import type { Candidate, Finding, VerifierVerdict } from "@bugbunny/shared";
import { describe, expect, it } from "vitest";
import { applyThreshold } from "./threshold.ts";
import type { GateItem } from "./types.ts";
import { applyVerification } from "./verification.ts";

function item(
  id: string,
  origin: Candidate["origin"],
  verdict?: Partial<VerifierVerdict>,
): GateItem {
  return {
    candidate: {
      id,
      origin,
      source: origin === "check" ? "check:secret-scan" : "finder:correctness",
      category: "correctness/off-by-one",
      severity: "medium",
      confidence: 0.8,
      title: "Loop reads one element past the end",
      explanation: "The bound should be exclusive.",
      location: { path: "src/a.ts", line: 3 },
      evidence: [],
    },
    citedText: "for (let i = 0; i <= n; i++) {",
    ...(verdict === undefined
      ? {}
      : {
          verdict: {
            candidateId: id,
            outcome: "confirmed",
            confidence: 0.9,
            reason: "Checked the loop bound against the array length.",
            method: "code-reading",
            evidence: [],
            ...verdict,
          },
        }),
  };
}

const required = { requireVerification: true };
const optional = { requireVerification: false };

describe("applyVerification", () => {
  it("keeps a candidate the verifier confirmed", () => {
    const { kept, dropped } = applyVerification([item("c_1", "finder", {})], required);

    expect(kept.map((i) => i.candidate.id)).toEqual(["c_1"]);
    expect(dropped).toEqual([]);
  });

  it.each([
    ["verification is required", required],
    ["verification is not required", optional],
  ])("drops a refuted candidate, with the verifier's reason, when %s", (_label, policy) => {
    const refuted = item("c_1", "finder", {
      outcome: "refuted",
      reason: "The array is padded, so the read is in bounds.",
    });

    const { kept, dropped } = applyVerification([refuted], policy);

    expect(kept).toEqual([]);
    expect(dropped).toEqual([
      {
        candidateId: "c_1",
        step: "verification",
        action: "dropped",
        reason: "refuted by the verifier: The array is padded, so the read is in bounds.",
      },
    ]);
  });

  it("holds back a finder's candidate that no verifier looked at", () => {
    const { kept, dropped } = applyVerification([item("c_1", "finder")], required);

    expect(kept).toEqual([]);
    expect(dropped[0]).toMatchObject({
      step: "verification",
      action: "dropped",
      reason: "no verifier confirmed it",
    });
  });

  it("holds back a candidate the verifier could not make its mind up about", () => {
    const unsure = item("c_1", "finder", {
      outcome: "unverified",
      reason: "The caller is in a file that could not be read.",
    });

    const { kept, dropped } = applyVerification([unsure], required);

    expect(kept).toEqual([]);
    expect(dropped[0]?.reason).toBe(
      "the verifier could not confirm it: The caller is in a file that could not be read.",
    );
  });

  it("keeps unconfirmed candidates when verification is not required", () => {
    const unsure = item("c_2", "finder", { outcome: "unverified" });

    const { kept } = applyVerification([item("c_1", "finder"), unsure], optional);

    expect(kept.map((i) => i.candidate.id)).toEqual(["c_1", "c_2"]);
  });

  it("never asks a deterministic check for a verdict", () => {
    const { kept, dropped } = applyVerification([item("c_1", "check")], required);

    expect(kept).toHaveLength(1);
    expect(dropped).toEqual([]);
  });
});

function finding(id: string, confidence: number, verifiedBy: Finding["verifiedBy"]): Finding {
  return {
    id,
    fingerprint: `fp-${id}`,
    category: "correctness/off-by-one",
    severity: "medium",
    confidence,
    title: "Loop reads one element past the end",
    explanation: "The bound should be exclusive.",
    location: { path: "src/a.ts", line: 3 },
    sources: ["finder:correctness"],
    verifiedBy,
    evidence: [],
  };
}

describe("applyThreshold", () => {
  it("drops a finding below the confidence floor and gives both numbers", () => {
    const { kept, dropped } = applyThreshold([finding("c_1", 0.4, "code-reading")], 0.7);

    expect(kept).toEqual([]);
    expect(dropped).toEqual([
      {
        candidateId: "c_1",
        step: "threshold",
        action: "dropped",
        reason: "confidence 0.4 is below the floor of 0.7",
      },
    ]);
  });

  it("keeps a finding exactly at the floor", () => {
    expect(applyThreshold([finding("c_1", 0.7, "code-reading")], 0.7).kept).toHaveLength(1);
  });

  it("exempts a deterministic check: a pattern match is not a guess", () => {
    const { kept } = applyThreshold([finding("c_1", 0.1, "deterministic-check")], 0.7);

    expect(kept).toHaveLength(1);
  });

  it("keeps everything when the floor is zero", () => {
    const { kept } = applyThreshold(
      [finding("c_1", 0, "unverified"), finding("c_2", 0.2, "code-reading")],
      0,
    );

    expect(kept).toHaveLength(2);
  });
});
