import { rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFixtureRepo,
  type FixtureCommit,
  type FixtureRepo,
} from "../testing/fixture-repo.ts";
import { createGitRuntime } from "./git-runtime.ts";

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
