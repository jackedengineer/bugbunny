import { rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFixtureRepo,
  type FixtureCommit,
  type FixtureRepo,
} from "../testing/fixture-repo.ts";
import { createGitRuntime } from "./git-runtime.ts";
import type { Runtime } from "./types.ts";

const repos: FixtureRepo[] = [];

async function runtimeFor(commits: FixtureCommit[]) {
  const repo = await createFixtureRepo(commits);
  repos.push(repo);
  const runtime = createGitRuntime({
    repoPath: repo.path,
    baseSha: repo.shas[0] ?? "",
    headSha: repo.shas.at(-1) ?? "",
  });
  return { repo, runtime };
}

afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => repo.cleanup()));
});

describe("GitRuntime.readFile", () => {
  it("returns a file's content with its line numbers", async () => {
    const { runtime } = await runtimeFor([{ files: { "src/a.ts": "one\ntwo\nthree\n" } }]);

    expect(await runtime.readFile("src/a.ts")).toEqual({
      ok: true,
      path: "src/a.ts",
      content: "one\ntwo\nthree\n",
      startLine: 1,
      endLine: 3,
      totalLines: 3,
      truncated: false,
      binary: false,
      isSymlink: false,
    });
  });

  it("returns the committed content, not what is in the working tree", async () => {
    const { repo, runtime } = await runtimeFor([
      { files: { "a.txt": "committed\n", "b.txt": "b\n" } },
    ]);
    await writeFile(join(repo.path, "a.txt"), "edited on disk, never committed\n");
    await rm(join(repo.path, "b.txt"));

    expect(await runtime.readFile("a.txt")).toMatchObject({ ok: true, content: "committed\n" });
    expect(await runtime.readFile("b.txt")).toMatchObject({ ok: true, content: "b\n" });
  });

  it("reads the base side of a change when asked", async () => {
    const { runtime } = await runtimeFor([
      { files: { "a.txt": "before\n" } },
      { files: { "a.txt": "after\n" } },
    ]);

    expect(await runtime.readFile("a.txt")).toMatchObject({ content: "after\n" });
    expect(await runtime.readFile("a.txt", { ref: "base" })).toMatchObject({ content: "before\n" });
  });

  it("returns only the requested lines", async () => {
    const { runtime } = await runtimeFor([{ files: { "a.txt": "1\n2\n3\n4\n5\n" } }]);

    expect(await runtime.readFile("a.txt", { startLine: 2, endLine: 4 })).toMatchObject({
      content: "2\n3\n4\n",
      startLine: 2,
      endLine: 4,
      totalLines: 5,
    });
  });

  it("clamps a line range that runs past the end of the file", async () => {
    const { runtime } = await runtimeFor([{ files: { "a.txt": "1\n2\n3\n" } }]);

    expect(await runtime.readFile("a.txt", { startLine: 3, endLine: 99 })).toMatchObject({
      content: "3\n",
      startLine: 3,
      endLine: 3,
    });
  });

  it.each(["/etc/passwd", "../outside.txt", "src/../../outside.txt", "-rf", "a.txt\0.png"])(
    "refuses the path %j",
    async (path) => {
      const { repo, runtime } = await runtimeFor([{ files: { "a.txt": "inside\n" } }]);
      // A real file sits just outside the repository, where a traversal would land.
      const outside = join(dirname(repo.path), "outside.txt");
      await writeFile(outside, "OUTSIDE\n");
      try {
        expect(await runtime.readFile(path)).toMatchObject({ ok: false, reason: "invalid-path" });
      } finally {
        await rm(outside, { force: true });
      }
    },
  );

  it("returns a symlink as its link text and never follows it", async () => {
    const { repo, runtime } = await runtimeFor([
      { files: { "a.txt": "inside\n", "link-out": { symlink: "../outside.txt" } } },
    ]);
    const outside = join(dirname(repo.path), "outside.txt");
    await writeFile(outside, "OUTSIDE\n");
    try {
      expect(await runtime.readFile("link-out")).toMatchObject({
        ok: true,
        isSymlink: true,
        content: "../outside.txt",
      });
    } finally {
      await rm(outside, { force: true });
    }
  });

  it("reports a submodule as unreadable", async () => {
    const repo = await createFixtureRepo([{ files: { "a.txt": "a\n" } }]);
    repos.push(repo);
    const pinned = repo.shas[0] ?? "";
    await repo.git(["update-index", "--add", "--cacheinfo", `160000,${pinned},libs/sub`]);
    await repo.git(["commit", "--quiet", "-m", "add submodule entry"]);
    const head = (await repo.git(["rev-parse", "HEAD"])).trim();
    const runtime = createGitRuntime({ repoPath: repo.path, baseSha: pinned, headSha: head });

    expect(await runtime.readFile("libs/sub")).toMatchObject({ ok: false, reason: "submodule" });
  });

  it("reports a directory as not a file, and a missing path as not found", async () => {
    const { runtime } = await runtimeFor([{ files: { "src/a.ts": "a\n" } }]);

    expect(await runtime.readFile("src")).toMatchObject({ ok: false, reason: "not-a-file" });
    expect(await runtime.readFile("src/missing.ts")).toMatchObject({
      ok: false,
      reason: "not-found",
    });
  });

  it("cuts a large file at a line boundary and says it was cut", async () => {
    const line = `${"x".repeat(99)}\n`;
    const { runtime } = await runtimeFor([{ files: { "big.txt": line.repeat(4000) } }]);

    const read = await runtime.readFile("big.txt");

    expect(read).toMatchObject({ ok: true, truncated: true });
    if (!read.ok) throw new Error("expected a successful read");
    expect(Buffer.byteLength(read.content)).toBeLessThanOrEqual(256 * 1024);
    expect(read.content.endsWith("\n")).toBe(true);
    expect(read.content.length % line.length).toBe(0);
  });

  it("flags a binary file and returns no content for it", async () => {
    const { runtime } = await runtimeFor([
      { files: { "logo.bin": new Uint8Array([137, 80, 78, 71, 0, 0, 1, 2]) } },
    ]);

    expect(await runtime.readFile("logo.bin")).toMatchObject({
      ok: true,
      binary: true,
      content: "",
    });
  });

  it("reads a file with wildcard characters in its name as that one file", async () => {
    const { runtime } = await runtimeFor([{ files: { "a*.txt": "star\n", "ab.txt": "plain\n" } }]);

    expect(await runtime.readFile("a*.txt")).toMatchObject({ ok: true, content: "star\n" });
  });
});

const tree = {
  "README.md": "# readme\nsearch target here\n",
  "src/a.ts": "export const a = 1;\n// search target in a\n",
  "src/lib/b.ts": "export const b = 2;\n",
  "src/ui/Button.tsx": "export function Button() {}\n",
  ".github/workflows/ci.yml": "name: ci\n",
  link: { symlink: "README.md" },
} as const;

describe("GitRuntime.listDir", () => {
  it("lists the repository root with the type of each entry", async () => {
    const { runtime } = await runtimeFor([{ files: tree }]);

    expect(await runtime.listDir("")).toEqual({
      ok: true,
      path: "",
      entries: [
        { name: ".github", type: "directory" },
        { name: "README.md", type: "file" },
        { name: "link", type: "symlink" },
        { name: "src", type: "directory" },
      ],
    });
  });

  it("lists a subdirectory, whatever form its path is given in", async () => {
    const { runtime } = await runtimeFor([{ files: tree }]);

    const listing = await runtime.listDir("./src/");

    expect(listing).toMatchObject({ ok: true, path: "src" });
    expect(listing.ok && listing.entries.map((entry) => entry.name)).toEqual(["a.ts", "lib", "ui"]);
  });

  it("reports a missing path, a file and a bad path each for what it is", async () => {
    const { runtime } = await runtimeFor([{ files: tree }]);

    expect(await runtime.listDir("nope")).toMatchObject({ ok: false, reason: "not-found" });
    expect(await runtime.listDir("README.md")).toMatchObject({
      ok: false,
      reason: "not-a-directory",
    });
    expect(await runtime.listDir("../")).toMatchObject({ ok: false, reason: "invalid-path" });
  });
});

describe("GitRuntime.glob", () => {
  it("finds tracked files by pattern, including those in dot-directories", async () => {
    const { runtime } = await runtimeFor([{ files: tree }]);

    expect(await runtime.glob("**/*.ts")).toEqual({
      ok: true,
      paths: ["src/a.ts", "src/lib/b.ts"],
      truncated: false,
    });
    expect(await runtime.glob("**/*.yml")).toMatchObject({ paths: [".github/workflows/ci.yml"] });
  });

  it("does not return files that exist on disk but were never committed", async () => {
    const { repo, runtime } = await runtimeFor([{ files: tree }]);
    await writeFile(join(repo.path, "untracked.ts"), "x\n");

    expect(await runtime.glob("*.ts")).toMatchObject({ ok: true, paths: [] });
  });

  it("cuts the result at the limit and says it was cut", async () => {
    const { runtime } = await runtimeFor([{ files: tree }]);

    const result = await runtime.glob("**", { maxResults: 2 });

    expect(result).toMatchObject({ ok: true, truncated: true });
    expect(result.ok && result.paths).toHaveLength(2);
  });

  it("refuses a pattern it cannot compile", async () => {
    const { runtime } = await runtimeFor([{ files: tree }]);

    expect(await runtime.glob("src/*.{ts")).toMatchObject({ ok: false, reason: "invalid-pattern" });
  });
});

describe("GitRuntime.grep", () => {
  it("returns the path, line number and text of each match", async () => {
    const { runtime } = await runtimeFor([{ files: tree }]);

    expect(await runtime.grep("search target")).toEqual({
      ok: true,
      hits: [
        { path: "README.md", line: 2, text: "search target here" },
        { path: "src/a.ts", line: 2, text: "// search target in a" },
      ],
      truncated: false,
    });
  });

  it("searches only the files a glob selects", async () => {
    const { runtime } = await runtimeFor([{ files: tree }]);

    const result = await runtime.grep("search target", { glob: "src/**" });

    expect(result.ok && result.hits.map((hit) => hit.path)).toEqual(["src/a.ts"]);
  });

  it("supports alternation", async () => {
    const { runtime } = await runtimeFor([{ files: tree }]);

    const result = await runtime.grep("const a|const b");

    expect(result.ok && result.hits.map((hit) => hit.path)).toEqual(["src/a.ts", "src/lib/b.ts"]);
  });

  it("returns no hits, successfully, when nothing matches", async () => {
    const { runtime } = await runtimeFor([{ files: tree }]);

    expect(await runtime.grep("nothing-like-this-anywhere")).toEqual({
      ok: true,
      hits: [],
      truncated: false,
    });
  });

  it("searches committed content, not the working tree", async () => {
    const { repo, runtime } = await runtimeFor([{ files: tree }]);
    await writeFile(join(repo.path, "README.md"), "only on disk: needle-on-disk\n");

    const result = await runtime.grep("needle-on-disk");

    expect(result.ok && result.hits).toEqual([]);
  });

  it("cuts the hits at the limit and says so", async () => {
    const lines = Array.from({ length: 20 }, (_, index) => `match ${index}`).join("\n");
    const { runtime } = await runtimeFor([{ files: { "many.txt": `${lines}\n` } }]);

    const result = await runtime.grep("match", { maxResults: 5 });

    expect(result).toMatchObject({ ok: true, truncated: true });
    expect(result.ok && result.hits).toHaveLength(5);
  });

  it("searches for a pattern that looks like an option as plain text", async () => {
    const { runtime } = await runtimeFor([
      { files: { "notes.txt": "run with --output=/tmp/leak to save\n" } },
    ]);

    const result = await runtime.grep("--output=/tmp/leak");

    expect(result.ok && result.hits).toEqual([
      { path: "notes.txt", line: 1, text: "run with --output=/tmp/leak to save" },
    ]);
  });

  it.each([
    ["an unbalanced group", "("],
    ["an empty pattern", ""],
    ["a newline", "a\nb"],
  ])("refuses %s as an invalid pattern", async (_label, pattern) => {
    const { runtime } = await runtimeFor([{ files: tree }]);

    expect(await runtime.grep(pattern)).toMatchObject({ ok: false, reason: "invalid-pattern" });
  });

  it("skips binary files", async () => {
    const bytes = new Uint8Array([...Buffer.from("needle"), 0, 1, 2, ...Buffer.from("needle")]);
    const { runtime } = await runtimeFor([{ files: { "blob.bin": bytes, "a.txt": "needle\n" } }]);

    const result = await runtime.grep("needle");

    expect(result.ok && result.hits.map((hit) => hit.path)).toEqual(["a.txt"]);
  });

  it("cuts a very long matching line and marks the cut", async () => {
    const { runtime } = await runtimeFor([{ files: { "min.js": `needle${"x".repeat(5000)}\n` } }]);

    const result = await runtime.grep("needle");
    const text = result.ok ? (result.hits[0]?.text ?? "") : "";

    expect(text.length).toBeLessThan(600);
    expect(text.endsWith("[cut]")).toBe(true);
  });

  it("stops a search that runs past its time limit", async () => {
    const repo = await createFixtureRepo([
      { files: { "huge.txt": `${"y".repeat(99)}\n`.repeat(300_000) } },
    ]);
    repos.push(repo);
    const sha = repo.shas[0] ?? "";
    const runtime = createGitRuntime({
      repoPath: repo.path,
      baseSha: sha,
      headSha: sha,
      searchTimeoutMs: 5,
    });

    expect(await runtime.grep("needle-that-is-not-there")).toMatchObject({
      ok: false,
      reason: "git-failed",
    });
  });
});

describe("GitRuntime", () => {
  it("exposes exactly four methods, all of which read", async () => {
    const { runtime } = await runtimeFor([{ files: tree }]);
    // If a method is added to the Runtime interface, this stops compiling.
    const methods: Record<keyof Runtime, true> = {
      readFile: true,
      listDir: true,
      glob: true,
      grep: true,
    };

    expect(Object.keys(runtime).sort()).toEqual(Object.keys(methods).sort());
  });
});
