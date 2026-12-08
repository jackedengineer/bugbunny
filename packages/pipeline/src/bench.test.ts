import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { review } from "./review.ts";
import { createFixtureRepo, type FixtureRepo } from "./testing/fixture-repo.ts";
import { stubFinder, stubVerifier } from "./testing/stub-stages.ts";

/**
 * The pipeline's own overhead, with the stages costing nothing: how long a
 * change at the size limit takes to diff, scan, check and gate. A model call
 * takes seconds, so this has to stay small beside it.
 */

const FILES = 150;
const LINES_PER_FILE = 40;
const CHANGED_PER_FILE = 12;
const BUDGET_MS = 5_000;

const path = (i: number) => `src/module-${String(i).padStart(3, "0")}/index.ts`;
const body = (i: number, changed: boolean) =>
  `${Array.from({ length: LINES_PER_FILE }, (_, n) =>
    changed && n < CHANGED_PER_FILE
      ? `export const value${n} = compute(${i}, ${n}) + 1;`
      : `export const value${n} = compute(${i}, ${n});`,
  ).join("\n")}\n`;

let repo: FixtureRepo;

beforeAll(async () => {
  const files = (changed: boolean) =>
    Object.fromEntries(Array.from({ length: FILES }, (_, i) => [path(i), body(i, changed)]));
  repo = await createFixtureRepo([{ files: files(false) }, { files: files(true) }]);
}, 60_000);

afterAll(async () => {
  await repo.cleanup();
});

describe("the pipeline's own overhead", () => {
  it("processes a 150-file change with stub stages in under five seconds", async () => {
    // One candidate in every file, so the gate reads all 150 to check them.
    const candidates = Array.from({ length: FILES }, (_, i) => ({
      category: `correctness/case-${i}`,
      severity: "medium",
      confidence: 0.9,
      title: `Problem in module ${i}`,
      explanation: "The value is off by one.",
      location: { path: path(i), line: 1 + (i % CHANGED_PER_FILE) },
    }));

    const started = performance.now();
    const result = await review(
      { repoPath: repo.path, base: "HEAD~1", head: "HEAD" },
      {
        finders: [stubFinder("everywhere", candidates)],
        verifier: stubVerifier(() => ({ outcome: "confirmed" })),
      },
    );
    const elapsed = performance.now() - started;

    // It did the whole job, not a shortcut.
    expect(result.status).toBe("complete");
    expect(result.report.files.reviewed).toBe(FILES);
    expect(result.snapshots.candidates).toHaveLength(FILES);
    expect(result.findings).toHaveLength(5);
    expect(result.heldBack.count).toBe(FILES - 5);
    expect(elapsed).toBeLessThan(BUDGET_MS);
    console.info(
      `bench: ${FILES} files, ${FILES * CHANGED_PER_FILE * 2} changed lines, ${FILES} candidates in ${Math.round(elapsed)} ms`,
    );
  }, 30_000);
});
