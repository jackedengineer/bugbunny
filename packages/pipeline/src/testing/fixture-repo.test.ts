import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFixtureRepo, type FixtureRepo } from "./fixture-repo.ts";

const repos: FixtureRepo[] = [];
async function build(...args: Parameters<typeof createFixtureRepo>): Promise<FixtureRepo> {
  const repo = await createFixtureRepo(...args);
  repos.push(repo);
  return repo;
}

afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => repo.cleanup()));
});

describe("createFixtureRepo", () => {
  it("creates the described commits and returns one SHA per commit", async () => {
    const repo = await build([
      { files: { "src/a.ts": "export const a = 1;\n" } },
      { files: { "src/a.ts": "export const a = 2;\n" } },
    ]);

    expect(repo.shas).toHaveLength(2);
    expect(await repo.git(["show", `${repo.shas[0]}:src/a.ts`])).toBe("export const a = 1;\n");
    expect(await repo.git(["show", `${repo.shas[1]}:src/a.ts`])).toBe("export const a = 2;\n");
  });

  it("produces the same SHAs every time for the same description", async () => {
    const commits = [{ files: { "README.md": "# hello\n" } }, { files: { "b.txt": "b\n" } }];

    const first = await build(commits);
    const second = await build(commits);

    expect(second.shas).toEqual(first.shas);
  });

  it("ignores the user's git configuration", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bugbunny-gitconfig-"));
    const hostileConfig = join(dir, "config");
    // Signing would fail here: there is no key. The builder must not read this file.
    await writeFile(hostileConfig, "[commit]\n\tgpgsign = true\n[user]\n\tname = Someone Else\n");
    const previous = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = hostileConfig;
    try {
      const repo = await build([{ files: { "a.txt": "a\n" } }]);
      expect(await repo.git(["log", "-1", "--format=%an"])).toBe("Fixture Author\n");
    } finally {
      if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = previous;
    }
  });

  it("deletes a file when its content is null", async () => {
    const repo = await build([
      { files: { "keep.txt": "k\n", "gone.txt": "g\n" } },
      { files: { "gone.txt": null } },
    ]);

    const tracked = await repo.git(["ls-tree", "-r", "--name-only", "HEAD"]);
    expect(tracked).toBe("keep.txt\n");
  });

  it("records a rename that git detects as a rename", async () => {
    const repo = await build([
      { files: { "old-name.ts": "export const value = 'unchanged content';\n" } },
      { rename: { "old-name.ts": "new-name.ts" } },
    ]);

    const status = await repo.git(["diff", "--name-status", "-M", repo.shas[0] ?? "", "HEAD"]);
    expect(status).toBe("R100\told-name.ts\tnew-name.ts\n");
  });

  it("stores binary content, symlinks and executable files with the right modes", async () => {
    const repo = await build([
      {
        files: {
          "logo.bin": new Uint8Array([0, 159, 146, 150, 0, 255]),
          "link-to-readme": { symlink: "README.md" },
          "run.sh": { executable: "#!/bin/sh\necho hi\n" },
          "README.md": "# readme\n",
        },
      },
    ]);

    const tree = await repo.git(["ls-tree", "HEAD"]);
    expect(tree).toMatch(/^120000 blob \w+\tlink-to-readme$/m);
    expect(tree).toMatch(/^100755 blob \w+\trun\.sh$/m);
    expect(tree).toMatch(/^100644 blob \w+\tlogo\.bin$/m);
  });

  it("commits on a named branch so histories can diverge", async () => {
    const repo = await build([
      { files: { "base.txt": "base\n" } },
      { branch: "feature", files: { "feature.txt": "f\n" } },
      { branch: "main", files: { "main.txt": "m\n" } },
    ]);

    const mergeBase = await repo.git(["merge-base", "main", "feature"]);
    expect(mergeBase.trim()).toBe(repo.shas[0]);
  });

  it("removes the repository on cleanup", async () => {
    const repo = await createFixtureRepo([{ files: { "a.txt": "a\n" } }]);
    expect(existsSync(repo.path)).toBe(true);

    await repo.cleanup();

    expect(existsSync(repo.path)).toBe(false);
  });
});
