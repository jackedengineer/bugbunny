import { afterEach, describe, expect, it } from "vitest";
import {
  createFixtureRepo,
  type FixtureCommit,
  type FixtureRepo,
} from "../testing/fixture-repo.ts";
import type { ChangedFile, ChangeSet } from "./change-set.ts";
import { computeChangeSet } from "./compute.ts";

const repos: FixtureRepo[] = [];

/** Builds a repository and returns the change set between its first and last commit. */
async function changeSetOf(commits: FixtureCommit[]): Promise<ChangeSet> {
  const repo = await createFixtureRepo(commits);
  repos.push(repo);
  const base = repo.shas[0] ?? "";
  const head = repo.shas.at(-1) ?? "";
  const result = await computeChangeSet(repo.path, base, head);
  if (!result.ok) throw new Error(result.message);
  return result.changeSet;
}

function only(changeSet: ChangeSet): ChangedFile {
  expect(changeSet.files).toHaveLength(1);
  return changeSet.files[0] as ChangedFile;
}

afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => repo.cleanup()));
});

const seed = { files: { "seed.txt": "seed\n" } };

describe("computeChangeSet", () => {
  it("reports an added file with its lines numbered from one", async () => {
    const file = only(await changeSetOf([seed, { files: { "src/new.ts": "one\ntwo\n" } }]));

    expect(file).toMatchObject({ path: "src/new.ts", status: "added", kind: "file" });
    expect(file.hunks[0]?.added).toEqual([
      { line: 1, text: "one" },
      { line: 2, text: "two" },
    ]);
    expect(file).toMatchObject({ addedLines: 2, removedLines: 0 });
  });

  it("reports a modified file with the head-side line number of the change", async () => {
    const file = only(
      await changeSetOf([
        { files: { "a.txt": "one\ntwo\nthree\n" } },
        { files: { "a.txt": "one\nTWO\nthree\n" } },
      ]),
    );

    expect(file).toMatchObject({ path: "a.txt", status: "modified" });
    expect(file.hunks).toHaveLength(1);
    expect(file.hunks[0]?.added).toEqual([{ line: 2, text: "TWO" }]);
  });

  it("reports separate hunks for separate edits in one file", async () => {
    const lines = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
    const edited = lines.map((line, index) => (index === 0 || index === 9 ? `${line}!` : line));
    const file = only(
      await changeSetOf([
        { files: { "a.txt": `${lines.join("\n")}\n` } },
        { files: { "a.txt": `${edited.join("\n")}\n` } },
      ]),
    );

    expect(file.hunks.map((hunk) => hunk.added[0])).toEqual([
      { line: 1, text: "line 1!" },
      { line: 10, text: "line 10!" },
    ]);
  });

  it("reports a deleted file with no hunks", async () => {
    const file = only(
      await changeSetOf([
        { files: { "keep.txt": "k\n", "gone.txt": "a\nb\n" } },
        { files: { "gone.txt": null } },
      ]),
    );

    expect(file).toMatchObject({ path: "gone.txt", status: "deleted", removedLines: 2 });
    expect(file.hunks).toEqual([]);
  });

  it("reports a pure rename with its old path and no hunks", async () => {
    const file = only(
      await changeSetOf([
        { files: { "old.ts": "export const value = 'unchanged content here';\n" } },
        { rename: { "old.ts": "new.ts" } },
      ]),
    );

    expect(file).toMatchObject({ path: "new.ts", oldPath: "old.ts", status: "renamed" });
    expect(file.hunks).toEqual([]);
  });

  it("reports a rename with an edit as a rename that has hunks", async () => {
    const body = Array.from({ length: 20 }, (_, index) => `const v${index} = ${index};`);
    const file = only(
      await changeSetOf([
        { files: { "old.ts": `${body.join("\n")}\n` } },
        { rename: { "old.ts": "new.ts" }, files: { "new.ts": `${body.join("\n")}\nextra();\n` } },
      ]),
    );

    expect(file).toMatchObject({ path: "new.ts", oldPath: "old.ts", status: "renamed" });
    expect(file.hunks[0]?.added).toEqual([{ line: 21, text: "extra();" }]);
  });

  it("reads a file that has no trailing newline", async () => {
    const file = only(await changeSetOf([seed, { files: { "a.txt": "no newline" } }]));

    expect(file.hunks[0]?.added).toEqual([{ line: 1, text: "no newline" }]);
  });

  it("reports a removal as a hunk with no added lines", async () => {
    const file = only(
      await changeSetOf([
        { files: { "a.txt": "one\ntwo\nthree\n" } },
        { files: { "a.txt": "one\nthree\n" } },
      ]),
    );

    expect(file.hunks).toHaveLength(1);
    expect(file.hunks[0]).toMatchObject({ headLines: 0, added: [] });
    expect(file).toMatchObject({ addedLines: 0, removedLines: 1 });
  });

  it("keeps paths with spaces, quotes and non-ASCII characters exactly", async () => {
    const path = `dir with space/it's "quoted" ü.txt`;
    const file = only(await changeSetOf([seed, { files: { [path]: "content\n" } }]));

    expect(file.path).toBe(path);
    expect(file.hunks[0]?.added).toEqual([{ line: 1, text: "content" }]);
  });

  it("reads a path with wildcard characters as that one file, not as a pattern", async () => {
    const changeSet = await changeSetOf([
      seed,
      { files: { "a*.txt": "star\n", "ab.txt": "plain\n", ":(top)colon.txt": "colon\n" } },
    ]);
    const added = Object.fromEntries(
      changeSet.files.map((file) => [file.path, file.hunks.flatMap((hunk) => hunk.added)]),
    );

    expect(added).toEqual({
      ":(top)colon.txt": [{ line: 1, text: "colon" }],
      "a*.txt": [{ line: 1, text: "star" }],
      "ab.txt": [{ line: 1, text: "plain" }],
    });
  });

  it("reports a change of file mode alone as a modification with no hunks", async () => {
    const file = only(
      await changeSetOf([
        { files: { "run.sh": "#!/bin/sh\n" } },
        { files: { "run.sh": { executable: "#!/bin/sh\n" } } },
      ]),
    );

    expect(file).toMatchObject({ status: "modified", modeChanged: true });
    expect(file.hunks).toEqual([]);
  });

  it("flags a binary file and gives it no hunks", async () => {
    const file = only(
      await changeSetOf([seed, { files: { "logo.bin": new Uint8Array([0, 1, 2, 0, 255, 254]) } }]),
    );

    expect(file).toMatchObject({ path: "logo.bin", status: "added", binary: true });
    expect(file.hunks).toEqual([]);
  });

  it("identifies a symlink by its kind", async () => {
    const file = only(await changeSetOf([seed, { files: { link: { symlink: "seed.txt" } } }]));

    expect(file).toMatchObject({ path: "link", kind: "symlink" });
  });

  it("reports an added empty file with no hunks and no lines", async () => {
    const file = only(await changeSetOf([seed, { files: { "empty.txt": "" } }]));

    expect(file).toMatchObject({ status: "added", addedLines: 0, binary: false });
    expect(file.hunks).toEqual([]);
  });

  it("treats file content that looks like diff syntax as content", async () => {
    const file = only(
      await changeSetOf([seed, { files: { "notes.diff": "++ b/x\n-- a/x\n@@ -1 +1 @@\n" } }]),
    );

    expect(file.hunks[0]?.added.map((line) => line.text)).toEqual([
      "++ b/x",
      "-- a/x",
      "@@ -1 +1 @@",
    ]);
  });

  it("lists every changed file, in path order", async () => {
    const changeSet = await changeSetOf([
      { files: { "b.txt": "b\n", "c.txt": "c\n" } },
      { files: { "a.txt": "a\n", "b.txt": "B\n", "c.txt": null } },
    ]);

    expect(changeSet.files.map((file) => [file.path, file.status])).toEqual([
      ["a.txt", "added"],
      ["b.txt", "modified"],
      ["c.txt", "deleted"],
    ]);
  });

  it("does not load hunks for an excluded file, and says why", async () => {
    const changeSet = await changeSetOf([
      seed,
      { files: { "package-lock.json": '{ "lockfileVersion": 3 }\n', "src/a.ts": "a\n" } },
    ]);
    const byPath = Object.fromEntries(changeSet.files.map((file) => [file.path, file]));

    expect(byPath["package-lock.json"]).toMatchObject({ exclusion: "lockfile", hunks: [] });
    expect(byPath["src/a.ts"]?.exclusion).toBeUndefined();
    expect(byPath["src/a.ts"]?.hunks).toHaveLength(1);
  });

  it("excludes a file whose header marks it as generated, even when the edit is elsewhere", async () => {
    const body = Array.from({ length: 30 }, (_, index) => `export const v${index} = ${index};`);
    const before = ["// @generated by codegen. Do not edit by hand.", ...body];
    const after = before.map((line, index) => (index === 25 ? `${line} // changed` : line));
    const file = only(
      await changeSetOf([
        { files: { "src/schema.ts": `${before.join("\n")}\n` } },
        { files: { "src/schema.ts": `${after.join("\n")}\n` } },
      ]),
    );

    expect(file).toMatchObject({ exclusion: "generated file", hunks: [] });
  });

  it("reviews a file that only mentions a generated marker far from the top", async () => {
    const lines = Array.from({ length: 15 }, (_, index) => `const v${index} = ${index};`);
    const file = only(
      await changeSetOf([
        seed,
        { files: { "src/detect.ts": `${lines.join("\n")}\nconst marker = "@generated";\n` } },
      ]),
    );

    expect(file.exclusion).toBeUndefined();
    expect(file.hunks).toHaveLength(1);
  });

  it("tags a reviewable file with its risks and gives an excluded file none", async () => {
    const changeSet = await changeSetOf([
      seed,
      { files: { "src/auth/login.ts": "login\n", "dist/auth/login.js": "built\n" } },
    ]);
    const byPath = Object.fromEntries(changeSet.files.map((file) => [file.path, file]));

    expect(byPath["src/auth/login.ts"]?.riskTags).toEqual(["authentication"]);
    expect(byPath["dist/auth/login.js"]).toMatchObject({
      exclusion: "vendored or build output",
      riskTags: [],
    });
  });

  it("marks files over the size limit as not reviewed and loads no hunks for them", async () => {
    const repo = await createFixtureRepo([
      seed,
      { files: { "a.ts": "a\n", "src/auth/login.ts": "login\n" } },
    ]);
    repos.push(repo);
    const [base = "", head = ""] = repo.shas;

    const result = await computeChangeSet(repo.path, base, head, {
      maxFiles: 1,
      maxChangedLines: 4000,
    });
    if (!result.ok) throw new Error(result.message);
    const byPath = Object.fromEntries(result.changeSet.files.map((file) => [file.path, file]));

    expect(byPath["a.ts"]).toMatchObject({ notReviewed: true, hunks: [] });
    expect(byPath["src/auth/login.ts"]?.notReviewed).toBeUndefined();
    expect(byPath["src/auth/login.ts"]?.hunks).toHaveLength(1);
  });

  it("returns no files when the two commits are the same", async () => {
    const repo = await createFixtureRepo([seed]);
    repos.push(repo);
    const sha = repo.shas[0] ?? "";

    const result = await computeChangeSet(repo.path, sha, sha);

    expect(result.ok && result.changeSet.files).toEqual([]);
  });

  it("fails, without throwing, when a commit does not exist", async () => {
    const repo = await createFixtureRepo([seed]);
    repos.push(repo);

    const result = await computeChangeSet(repo.path, "0".repeat(40), repo.shas[0] ?? "");

    expect(result.ok).toBe(false);
  });
});
