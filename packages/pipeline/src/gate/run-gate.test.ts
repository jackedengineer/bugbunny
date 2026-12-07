import { GATE_STEPS, GateConfig, type VerifierVerdict } from "@bugbunny/shared";
import { afterEach, describe, expect, it } from "vitest";
import { computeChangeSet } from "../diff/compute.ts";
import { createGitRuntime } from "../runtime/git-runtime.ts";
import { createFixtureRepo, type FixtureRepo } from "../testing/fixture-repo.ts";
import { GATE_ORDER, gateDecide, gateIntake, tally } from "./run-gate.ts";
import { createSuppressionStore, NO_SUPPRESSIONS } from "./suppression.ts";

const repos: FixtureRepo[] = [];
afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => repo.cleanup()));
});

/** A repository whose change adds lines 21 to 30 of src/a.ts. */
async function setup() {
  const line = (n: number) => `const v${n} = ${n};`;
  const before = Array.from({ length: 20 }, (_, i) => line(i + 1));
  const after = [...before, ...Array.from({ length: 10 }, (_, i) => line(i + 21))];
  const repo = await createFixtureRepo([
    { files: { "src/a.ts": `${before.join("\n")}\n`, "src/old.ts": "export const old = 1;\n" } },
    { files: { "src/a.ts": `${after.join("\n")}\n` } },
  ]);
  repos.push(repo);
  const [base = "", head = ""] = repo.shas;
  const diff = await computeChangeSet(repo.path, base, head);
  if (!diff.ok) throw new Error(diff.message);
  const runtime = createGitRuntime({ repoPath: repo.path, baseSha: base, headSha: head });
  return { runtime, changeSet: diff.changeSet };
}

function raw(line: number, overrides: Record<string, unknown> = {}) {
  return {
    category: "correctness/wrong-constant",
    severity: "medium",
    confidence: 0.6,
    title: `Wrong constant on line ${line}`,
    explanation: "The value does not match its name.",
    location: { path: "src/a.ts", line },
    ...overrides,
  };
}

function counter(): () => string {
  let next = 1;
  return () => `c_${next++}`;
}

function verdict(candidateId: string, overrides: Partial<VerifierVerdict> = {}): VerifierVerdict {
  return {
    candidateId,
    outcome: "confirmed",
    confidence: 0.9,
    reason: "Read the line; the value is wrong.",
    method: "code-reading",
    evidence: [],
    ...overrides,
  };
}

const config = GateConfig.parse({});

describe("the gate's order", () => {
  it("is validation followed by the seven steps the contract lists", () => {
    expect(["validation", ...GATE_ORDER]).toEqual([...GATE_STEPS]);
  });

  it("stops a candidate at the earliest step that applies to it", async () => {
    const { runtime, changeSet } = await setup();
    const intake = await gateIntake({
      outputs: [
        {
          source: "finder:correctness",
          origin: "finder",
          candidates: [
            raw(21, { location: { path: "src/ghost.ts", line: 1 } }), // c_1: missing file, and refuted
            raw(3), // c_2: far from the change, and refuted
            raw(22), // c_3: refuted, and low confidence
            raw(23), // c_4: low confidence, and suppressed
            raw(24), // c_5: suppressed, and would be over the cap
            raw(25),
            raw(26),
          ],
        },
      ],
      runtime,
      changeSet,
      config,
      nextId: counter(),
    });
    const fingerprintOf = (id: string) =>
      gateDecide({
        items: intake.items.filter((item) => item.candidate.id === id),
        verdicts: [verdict(id)],
        config,
        store: NO_SUPPRESSIONS,
      }).findings[0]?.fingerprint ?? "";

    const decided = gateDecide({
      items: intake.items,
      verdicts: [
        verdict("c_1", { outcome: "refuted" }),
        verdict("c_2", { outcome: "refuted" }),
        verdict("c_3", { outcome: "refuted", confidence: 0.1 }),
        verdict("c_4", { confidence: 0.2 }),
        verdict("c_5"),
        verdict("c_6"),
        verdict("c_7"),
      ],
      config: { ...config, maxFindings: 1 },
      store: createSuppressionStore({
        fingerprints: [fingerprintOf("c_4"), fingerprintOf("c_5")],
        categories: [],
      }),
    });

    const stoppedAt = Object.fromEntries(
      [...intake.decisions, ...decided.decisions]
        .filter((decision) => decision.action !== "kept")
        .map((decision) => [decision.candidateId, decision.step]),
    );
    expect(stoppedAt).toEqual({
      c_1: "location",
      c_2: "pre-existing",
      c_3: "verification",
      c_4: "threshold",
      c_5: "suppression",
      c_7: "cap",
    });
    expect(decided.findings.map((finding) => finding.id)).toEqual(["c_6"]);
  });
});

describe("the gate on a mixed batch", () => {
  it("accounts for every candidate: posted, or stopped at one step with a reason", async () => {
    const { runtime, changeSet } = await setup();
    const outputs = [
      {
        source: "finder:correctness",
        origin: "finder" as const,
        candidates: [
          "not even an object", // rejected at validation
          raw(21), // c_1: posted
          raw(21, { severity: "high" }), // c_2: same problem as c_1, merged
          raw(22, { location: { path: "src/old.ts", line: 1 } }), // c_3: pre-existing
          raw(23), // c_4: refuted
          raw(24), // c_5: never verified
          raw(25), // c_6: posted
          raw(26), // c_7: posted
        ],
      },
    ];

    const intake = await gateIntake({ outputs, runtime, changeSet, config, nextId: counter() });
    const decided = gateDecide({
      items: intake.items,
      verdicts: [
        verdict("c_1"),
        verdict("c_2"),
        verdict("c_4", { outcome: "refuted", reason: "The constant is correct." }),
        verdict("c_6"),
        verdict("c_7"),
      ],
      config,
      store: NO_SUPPRESSIONS,
    });
    const decisions = [...intake.decisions, ...decided.decisions];
    const held = tally(intake.rejected.length, decisions);

    // Posted: the merged c_2 (the more severe of the pair), c_6 and c_7.
    expect(decided.findings.map((finding) => finding.id)).toEqual(["c_2", "c_6", "c_7"]);
    expect(decided.findings[0]?.sources).toEqual(["finder:correctness"]);

    // Every candidate that was not posted has exactly one decision, with a reason.
    const stopped = decisions.filter((decision) => decision.action !== "kept");
    expect(stopped.map((decision) => decision.candidateId).sort()).toEqual([
      "c_1",
      "c_3",
      "c_4",
      "c_5",
    ]);
    expect(stopped.every((decision) => decision.reason.length > 0)).toBe(true);

    // And the counts add up: eight came in, three went out, five were held back.
    expect(held.byStep).toMatchObject({
      validation: 1,
      location: 0,
      "pre-existing": 1,
      verification: 2,
      merge: 1,
      threshold: 0,
      suppression: 0,
      cap: 0,
    });
    expect(held.count).toBe(8 - decided.findings.length);
  });

  it("hands the verifier only candidates that passed the intake checks", async () => {
    const { runtime, changeSet } = await setup();

    const intake = await gateIntake({
      outputs: [
        {
          source: "finder:correctness",
          origin: "finder",
          candidates: [raw(21), raw(900), raw(2), raw(22)],
        },
      ],
      runtime,
      changeSet,
      config,
      nextId: counter(),
    });

    expect(intake.candidates.map((candidate) => candidate.id)).toEqual([
      "c_1",
      "c_2",
      "c_3",
      "c_4",
    ]);
    expect(intake.items.map((item) => item.candidate.id)).toEqual(["c_1", "c_4"]);
  });

  it("lets a refutation win when a candidate somehow has two verdicts", async () => {
    const { runtime, changeSet } = await setup();
    const intake = await gateIntake({
      outputs: [{ source: "finder:correctness", origin: "finder", candidates: [raw(21)] }],
      runtime,
      changeSet,
      config,
      nextId: counter(),
    });

    const decided = gateDecide({
      items: intake.items,
      verdicts: [verdict("c_1"), verdict("c_1", { outcome: "refuted" })],
      config,
      store: NO_SUPPRESSIONS,
    });

    expect(decided.findings).toEqual([]);
  });

  it("reports what survived the verifier, for the evals to read", async () => {
    const { runtime, changeSet } = await setup();
    const intake = await gateIntake({
      outputs: [{ source: "finder:correctness", origin: "finder", candidates: [raw(21), raw(22)] }],
      runtime,
      changeSet,
      config,
      nextId: counter(),
    });

    const decided = gateDecide({
      items: intake.items,
      verdicts: [verdict("c_1"), verdict("c_2", { outcome: "refuted" })],
      config,
      store: NO_SUPPRESSIONS,
    });

    expect(decided.afterVerifier.map((candidate) => candidate.id)).toEqual(["c_1"]);
  });
});
