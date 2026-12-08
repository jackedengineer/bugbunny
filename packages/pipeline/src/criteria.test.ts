import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

/**
 * Keeps the table in the package README honest: every success criterion in
 * the spec has a row, and every row names something that is really there.
 */

const here = (path: string) => new URL(path, import.meta.url);

/** Criteria whose test is not written yet. Empty when the module is done. */
const PENDING: number[] = [39];

async function rows(): Promise<Array<{ criterion: number; file: string; test: string }>> {
  const readme = await readFile(here("../README.md"), "utf8");
  const found = [];
  for (const line of readme.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    // A table row splits into an empty cell, four columns and an empty cell.
    const [, number = "", , file = "", test = ""] = cells;
    if (cells.length !== 6 || !/^\d+$/.test(number)) continue;
    found.push({ criterion: Number(number), file: file.replace(/`/g, ""), test });
  }
  return found;
}

async function criteriaInSpec(): Promise<number[]> {
  const spec = await readFile(here("../../../spec/SPEC-review-pipeline.md"), "utf8");
  const section = spec.slice(spec.indexOf("## Success Criteria"), spec.indexOf("## Out of Scope"));
  return [...section.matchAll(/^(\d+)\. /gm)].map((match) => Number(match[1]));
}

describe("the table of success criteria", () => {
  it("has a row for every criterion in the spec", async () => {
    const inSpec = await criteriaInSpec();
    const inTable = new Set((await rows()).map((row) => row.criterion));

    expect(inSpec.length).toBeGreaterThanOrEqual(43);
    expect(inSpec.filter((n) => !inTable.has(n))).toEqual(PENDING);
  });

  it("names only tests that exist", async () => {
    const missing: string[] = [];
    for (const row of await rows()) {
      const source = await readFile(here(`./${row.file}`), "utf8").catch(() => null);
      if (source === null) missing.push(`${row.criterion}: no such file ${row.file}`);
      else if (!source.includes(row.test))
        missing.push(`${row.criterion}: ${row.file} has no "${row.test}"`);
    }

    expect(missing).toEqual([]);
  });
});
