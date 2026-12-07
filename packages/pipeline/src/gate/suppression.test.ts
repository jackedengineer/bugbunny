import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Finding, Severity } from "@bugbunny/shared";
import { afterEach, describe, expect, it } from "vitest";
import { applyCap } from "./cap.ts";
import { applySuppression, createSuppressionStore, loadSuppressionStore } from "./suppression.ts";

function finding(id: string, overrides: Partial<Finding> = {}): Finding {
  return {
    id,
    fingerprint: `fp-${id}`,
    category: "correctness/off-by-one",
    severity: "medium",
    confidence: 0.8,
    title: `Problem ${id}`,
    explanation: "Explanation.",
    location: { path: "src/a.ts", line: 3 },
    sources: ["finder:correctness"],
    verifiedBy: "code-reading",
    evidence: [],
    ...overrides,
  };
}

const critical = ["secret"];

describe("applySuppression", () => {
  it("drops a finding whose fingerprint was dismissed before", () => {
    const store = createSuppressionStore({ fingerprints: ["fp-c_1"], categories: [] });

    const { kept, dropped } = applySuppression([finding("c_1"), finding("c_2")], store, critical);

    expect(kept.map((f) => f.id)).toEqual(["c_2"]);
    expect(dropped).toEqual([
      {
        candidateId: "c_1",
        step: "suppression",
        action: "dropped",
        reason: "this exact finding was dismissed before (fingerprint fp-c_1)",
      },
    ]);
  });

  it("drops a finding whose category is dismissed for the repository", () => {
    const store = createSuppressionStore({
      fingerprints: [],
      categories: ["correctness/off-by-one"],
    });

    const { kept, dropped } = applySuppression([finding("c_1")], store, critical);

    expect(kept).toEqual([]);
    expect(dropped[0]?.reason).toBe(
      "the category correctness/off-by-one is dismissed for this repository",
    );
  });

  it("drops every finding in a dismissed area", () => {
    const store = createSuppressionStore({ fingerprints: [], categories: ["style/*"] });
    const findings = [
      finding("c_1", { category: "style/naming" }),
      finding("c_2", { category: "style/import-order" }),
      finding("c_3", { category: "styleguide/other" }),
    ];

    const { kept } = applySuppression(findings, store, critical);

    expect(kept.map((f) => f.id)).toEqual(["c_3"]);
  });

  it("never suppresses a finding in a critical area, however it is listed", () => {
    const store = createSuppressionStore({
      fingerprints: ["fp-c_1"],
      categories: ["secret/*", "secret/aws-access-key"],
    });
    const secret = finding("c_1", { category: "secret/aws-access-key" });

    const { kept, dropped } = applySuppression([secret], store, critical);

    expect(kept).toHaveLength(1);
    expect(dropped).toEqual([]);
  });
});

describe("loadSuppressionStore", () => {
  const dirs: string[] = [];
  async function fileWith(content: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "bugbunny-suppress-"));
    dirs.push(dir);
    const path = join(dir, "suppressions.json");
    await writeFile(path, content);
    return path;
  }
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it("loads fingerprints and categories from a file", async () => {
    const path = await fileWith(JSON.stringify({ version: 1, fingerprints: ["fp-c_1"] }));

    const loaded = await loadSuppressionStore(path);

    expect(loaded.ok && loaded.store.reasonFor(finding("c_1"))).toContain("fp-c_1");
    expect(loaded.ok && loaded.store.reasonFor(finding("c_2"))).toBeNull();
  });

  it("treats a file that does not exist yet as having no suppressions", async () => {
    const loaded = await loadSuppressionStore("/nonexistent/suppressions.json");

    expect(loaded.ok && loaded.store.reasonFor(finding("c_1"))).toBeNull();
  });

  it.each([
    ["is not JSON", "not json at all"],
    ["has the wrong shape", JSON.stringify({ version: 1, fingerprints: "fp-c_1" })],
    ["has an unknown version", JSON.stringify({ version: 2, fingerprints: [] })],
  ])("fails, without throwing, when the file %s", async (_label, content) => {
    const loaded = await loadSuppressionStore(await fileWith(content));

    expect(loaded.ok).toBe(false);
  });
});

describe("applyCap", () => {
  const ranked = (severity: Severity, confidence: number, id: string) =>
    finding(id, { severity, confidence });

  it("keeps the most severe, then the most confident, up to the cap", () => {
    const findings = [
      ranked("low", 0.99, "c_low"),
      ranked("high", 0.7, "c_high_less"),
      ranked("blocker", 0.6, "c_blocker"),
      ranked("high", 0.9, "c_high_more"),
    ];

    const { kept, dropped } = applyCap(findings, 3);

    expect(kept.map((f) => f.id)).toEqual(["c_blocker", "c_high_more", "c_high_less"]);
    expect(dropped).toEqual([
      {
        candidateId: "c_low",
        step: "cap",
        action: "dropped",
        reason: "ranked 4 of 4, below the cap of 3",
      },
    ]);
  });

  it("orders ties by path and line, so the result never depends on input order", () => {
    const a = finding("c_a", { location: { path: "src/b.ts", line: 1 } });
    const b = finding("c_b", { location: { path: "src/a.ts", line: 9 } });
    const c = finding("c_c", { location: { path: "src/a.ts", line: 2 } });

    expect(applyCap([a, b, c], 5).kept.map((f) => f.id)).toEqual(["c_c", "c_b", "c_a"]);
    expect(applyCap([c, a, b], 5).kept.map((f) => f.id)).toEqual(["c_c", "c_b", "c_a"]);
  });

  it("drops nothing when there are fewer findings than the cap", () => {
    expect(applyCap([finding("c_1")], 5)).toMatchObject({ dropped: [] });
  });
});
