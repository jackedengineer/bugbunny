import { describe, expect, it } from "vitest";
import { parseHunks } from "./parse-hunks.ts";

const header = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
].join("\n");

describe("parseHunks", () => {
  it("numbers added lines from the head-side start of the hunk", () => {
    const patch = `${header}\n@@ -2 +2,2 @@\n-old\n+new one\n+new two\n`;

    expect(parseHunks(patch)).toEqual([
      {
        baseStart: 2,
        baseLines: 1,
        headStart: 2,
        headLines: 2,
        added: [
          { line: 2, text: "new one" },
          { line: 3, text: "new two" },
        ],
      },
    ]);
  });

  it("reads a hunk that only removes lines as having no added lines", () => {
    const patch = `${header}\n@@ -5,2 +4,0 @@\n-gone\n-also gone\n`;

    expect(parseHunks(patch)).toEqual([
      { baseStart: 5, baseLines: 2, headStart: 4, headLines: 0, added: [] },
    ]);
  });

  it("reads the hunk of a newly added file", () => {
    const patch = `${header}\n@@ -0,0 +1,2 @@\n+first\n+second\n`;

    const [hunk] = parseHunks(patch);

    expect(hunk).toMatchObject({ baseStart: 0, baseLines: 0, headStart: 1, headLines: 2 });
  });

  it("returns every hunk of a file, each with its own line numbers", () => {
    const patch = `${header}\n@@ -1 +1 @@\n-a\n+A\n@@ -10 +10 @@\n-j\n+J\n`;

    expect(parseHunks(patch).map((hunk) => hunk.added)).toEqual([
      [{ line: 1, text: "A" }],
      [{ line: 10, text: "J" }],
    ]);
  });

  it("ignores the marker for a missing newline at the end of the file", () => {
    const patch = `${header}\n@@ -0,0 +1 @@\n+no newline\n\\ No newline at end of file\n`;

    expect(parseHunks(patch)[0]?.added).toEqual([{ line: 1, text: "no newline" }]);
  });

  it("treats added content that looks like diff syntax as content", () => {
    // A file whose own lines begin with "++ ", "-- " and "@@" produces these patch lines.
    const patch = `${header}\n@@ -0,0 +1,3 @@\n+++ b/not-a-header\n+-- a/not-a-header\n+@@ -1 +1 @@\n`;

    expect(parseHunks(patch)[0]?.added).toEqual([
      { line: 1, text: "++ b/not-a-header" },
      { line: 2, text: "-- a/not-a-header" },
      { line: 3, text: "@@ -1 +1 @@" },
    ]);
  });

  it("keeps an added empty line", () => {
    const patch = `${header}\n@@ -1,0 +2,2 @@\n+\n+after blank\n`;

    expect(parseHunks(patch)[0]?.added).toEqual([
      { line: 2, text: "" },
      { line: 3, text: "after blank" },
    ]);
  });

  it("returns nothing for a patch with no hunks", () => {
    expect(parseHunks(`${header}\n`)).toEqual([]);
    expect(parseHunks("")).toEqual([]);
  });
});
