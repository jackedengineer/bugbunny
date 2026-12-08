import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { TraceEvent } from "@bugbunny/shared";
import { afterEach, describe, expect, it } from "vitest";
import { FindingsFile } from "../output/write.ts";
import { createReview } from "../review.ts";
import { createFixtureRepo, type FixtureRepo } from "../testing/fixture-repo.ts";
import { stubFinder, stubVerifier } from "../testing/stub-stages.ts";

/**
 * The contract of the trace: from the file alone, anyone can say what became
 * of a candidate and why. So this test reads nothing but trace.jsonl to reach
 * its answers, and only then checks them against the findings.
 */

const repos: FixtureRepo[] = [];
afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => repo.cleanup()));
});

type Fate = { posted: true } | { posted: false; step: string; reason: string; mergedInto?: string };

interface Explained {
  /** By candidate id. */
  candidates: Map<string, { line: number; source: string; fate: Fate | null; decisions: number }>;
  /** Stage output that never became a candidate. */
  rejected: Array<{ source: string; reason: string }>;
  rulings: Map<string, string>;
}

/** Reads a trace file and works out what happened to every candidate. Uses nothing else. */
function explain(traceJsonl: string): Explained {
  const events = traceJsonl
    .trimEnd()
    .split("\n")
    .map((line) => TraceEvent.parse(JSON.parse(line)));
  const explained: Explained = { candidates: new Map(), rejected: [], rulings: new Map() };

  for (const event of events) {
    if (event.type === "candidate.emitted") {
      const { id, location, source } = event.data.candidate;
      explained.candidates.set(id, { line: location.line, source, fate: null, decisions: 0 });
    } else if (event.type === "candidate.rejected") {
      explained.rejected.push(event.data);
    } else if (event.type === "verifier.verdict") {
      explained.rulings.set(event.data.verdict.candidateId, event.data.verdict.outcome);
    } else if (event.type === "gate.decision") {
      const candidate = explained.candidates.get(event.data.candidateId);
      if (!candidate)
        throw new Error(`a decision about an unknown candidate: ${event.data.candidateId}`);
      candidate.decisions++;
      candidate.fate =
        event.data.action === "kept"
          ? { posted: true }
          : {
              posted: false,
              step: event.data.step,
              reason: event.data.reason,
              ...(event.data.mergedInto ? { mergedInto: event.data.mergedInto } : {}),
            };
    }
  }
  return explained;
}

async function run() {
  const line = (n: number) => `const v${n} = ${n};`;
  const before = Array.from({ length: 20 }, (_, i) => line(i + 1));
  const after = [...before, ...Array.from({ length: 12 }, (_, i) => line(i + 21))];
  const repo = await createFixtureRepo([
    { files: { "src/a.ts": `${before.join("\n")}\n` } },
    { files: { "src/a.ts": `${after.join("\n")}\n` } },
  ]);
  repos.push(repo);
  const outDir = join(repo.path, ".bugbunny");

  const raw = (n: number, overrides: Record<string, unknown> = {}) => ({
    category: "correctness/wrong-constant",
    severity: "medium",
    confidence: 0.9,
    title: `Wrong constant on line ${n}`,
    explanation: "The value does not match its name.",
    location: { path: "src/a.ts", line: n },
    ...overrides,
  });

  let tick = 0;
  const review = createReview({
    now: () => new Date(Date.UTC(2026, 11, 8, 12, 0, 0, tick++)),
    newRunId: () => "run_explain",
  });
  await review(
    { repoPath: repo.path, base: "HEAD~1", head: "HEAD", outDir, gate: { maxFindings: 2 } },
    {
      checks: [],
      finders: [
        stubFinder("logic", [
          raw(21, { severity: "high" }), // posted
          raw(22), // refuted by the verifier
          raw(23), // confirmed, but with too little confidence
          raw(3), // on a line the change did not touch
          raw(24, { location: { path: "src/gone.ts", line: 1 } }), // cites a file that is not there
          raw(25, { severity: "high" }), // posted
          raw(26, { severity: "low" }), // confirmed, but over the cap of two
          { title: "not a candidate at all" },
        ]),
        // The same problem as line 21, found by a second finder.
        stubFinder("second", [raw(21, { severity: "high" })]),
      ],
      verifier: stubVerifier((candidate) => ({
        outcome: candidate.location.line === 22 ? "refuted" : "confirmed",
        confidence: candidate.location.line === 23 ? 0.2 : 0.9,
        reason: candidate.location.line === 22 ? "The constant is correct." : "Read the line.",
      })),
    },
  );

  return {
    trace: await readFile(join(outDir, "trace.jsonl"), "utf8"),
    findings: FindingsFile.parse(JSON.parse(await readFile(join(outDir, "findings.json"), "utf8"))),
  };
}

describe("explaining a run from its trace file", () => {
  it("says why one candidate was posted and why each of the others was not", async () => {
    const { trace } = await run();

    const explained = explain(trace);
    const fateOf = (line: number, source = "finder:logic") =>
      [...explained.candidates.values()].find((c) => c.line === line && c.source === source)?.fate;

    expect(fateOf(21)).toEqual({ posted: true });
    expect(fateOf(25)).toEqual({ posted: true });
    expect(fateOf(22)).toEqual({
      posted: false,
      step: "verification",
      reason: "refuted by the verifier: The constant is correct.",
    });
    expect(fateOf(23)).toMatchObject({ posted: false, step: "threshold" });
    expect(fateOf(3)).toMatchObject({ posted: false, step: "pre-existing" });
    expect(fateOf(1)).toMatchObject({
      posted: false,
      step: "location",
      reason: expect.stringContaining("src/gone.ts"),
    });
    expect(fateOf(26)).toMatchObject({ posted: false, step: "cap" });
    // The second finder's copy was folded into the first, and the trace says which.
    const first = [...explained.candidates.entries()].find(([, c]) => c.line === 21)?.[0];
    expect(fateOf(21, "finder:second")).toMatchObject({
      posted: false,
      step: "merge",
      mergedInto: first,
    });
    // What never became a candidate is there too, with where it came from.
    expect(explained.rejected).toEqual([
      { source: "finder:logic", reason: expect.stringContaining("category") },
    ]);
    expect(explained.rulings.get(first ?? "")).toBe("confirmed");
  });

  it("gives every candidate exactly one final answer, each with a reason", async () => {
    const { trace } = await run();

    const explained = explain(trace);

    expect(explained.candidates.size).toBe(8);
    for (const [id, candidate] of explained.candidates) {
      expect(candidate.decisions, `candidate ${id}`).toBe(1);
      expect(candidate.fate, `candidate ${id}`).not.toBeNull();
      if (candidate.fate && !candidate.fate.posted) {
        expect(candidate.fate.reason.length, `candidate ${id}`).toBeGreaterThan(0);
      }
    }
  });

  it("agrees with the findings that were written", async () => {
    const { trace, findings } = await run();

    const explained = explain(trace);
    const posted = [...explained.candidates.entries()]
      .filter(([, candidate]) => candidate.fate?.posted)
      .map(([id]) => id)
      .sort();
    const notPosted = [...explained.candidates.values()].filter((c) => c.fate && !c.fate.posted);

    expect(posted).toEqual(findings.findings.map((finding) => finding.id).sort());
    expect(notPosted.length + explained.rejected.length).toBe(findings.heldBack.count);
  });
});
