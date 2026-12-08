import { describe, expect, it } from "vitest";
import type { ChangedFile } from "./change-set.ts";
import { overLimit } from "./limit.ts";
import { riskTagsFor } from "./risk.ts";

function file(path: string, lines = 10, extra: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path,
    status: "modified",
    kind: "file",
    binary: false,
    modeChanged: false,
    addedLines: lines,
    removedLines: 0,
    riskTags: riskTagsFor(path),
    hunks: [],
    ...extra,
  };
}

const roomy = { maxFiles: 150, maxChangedLines: 4000 };

describe("overLimit", () => {
  it("leaves every file in when the change is within both limits", () => {
    const files = [file("a.ts"), file("b.ts")];

    expect(overLimit(files, roomy)).toEqual([]);
  });

  it("keeps high-risk files first when there are too many files", () => {
    const files = [file("a.ts"), file("b.ts"), file("src/auth/login.ts")];

    expect(overLimit(files, { ...roomy, maxFiles: 2 })).toEqual(["b.ts"]);
  });

  it("ranks an API route above plain code and below high-risk code", () => {
    const files = [file("a.ts"), file("pages/api/users.ts"), file("src/billing/charge.ts")];

    expect(overLimit(files, { ...roomy, maxFiles: 2 })).toEqual(["a.ts"]);
    expect(overLimit(files, { ...roomy, maxFiles: 1 })).toEqual(["a.ts", "pages/api/users.ts"]);
  });

  it("takes code before documentation, whatever their paths", () => {
    // Found on this repository's own history: a batch of Markdown files sorted
    // first by path and used up the budget, and the code was left out.
    const files = [file("docs/guide.md", 300), file("docs/notes.md", 300), file("src/z.ts", 300)];

    expect(overLimit(files, { ...roomy, maxChangedLines: 700 })).toEqual(["docs/notes.md"]);
    expect(overLimit(files, { ...roomy, maxFiles: 1 })).toEqual(["docs/guide.md", "docs/notes.md"]);
  });

  it("skips a file that does not fit the line budget and keeps smaller ones after it", () => {
    const files = [file("a.ts", 900), file("b.ts", 500), file("c.ts", 100)];

    expect(overLimit(files, { ...roomy, maxChangedLines: 1000 })).toEqual(["b.ts"]);
  });

  it("counts removed lines as well as added ones", () => {
    const files = [file("a.ts", 400, { removedLines: 400 }), file("b.ts", 300)];

    expect(overLimit(files, { ...roomy, maxChangedLines: 1000 })).toEqual(["b.ts"]);
  });

  it("does not count excluded files against either limit", () => {
    const files = [
      file("pnpm-lock.yaml", 9000, { exclusion: "lockfile", riskTags: [] }),
      file("a.ts"),
    ];

    expect(overLimit(files, { maxFiles: 1, maxChangedLines: 100 })).toEqual([]);
  });

  it("never drops a deleted file, which has nothing left to read", () => {
    const files = [file("a.ts"), file("gone.ts", 0, { status: "deleted", removedLines: 5000 })];

    expect(overLimit(files, { maxFiles: 1, maxChangedLines: 100 })).toEqual([]);
  });

  it("returns the files left out in path order", () => {
    const files = [file("d.ts"), file("c.ts"), file("b.ts"), file("src/auth/a.ts")];

    expect(overLimit(files, { ...roomy, maxFiles: 1 })).toEqual(["b.ts", "c.ts", "d.ts"]);
  });
});
