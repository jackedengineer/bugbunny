import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFixtureRepo, type FixtureRepo } from "../testing/fixture-repo.ts";
import { git } from "./exec.ts";

const cleanups: Array<() => Promise<void>> = [];
async function fixture(...args: Parameters<typeof createFixtureRepo>): Promise<FixtureRepo> {
  const repo = await createFixtureRepo(...args);
  cleanups.push(repo.cleanup);
  return repo;
}
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bugbunny-exec-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

describe("git", () => {
  it("runs a read command and returns its output", async () => {
    const repo = await fixture([{ files: { "a.txt": "a\n" } }]);

    const result = await git(repo.path, ["rev-parse", "HEAD"]);

    expect(result.ok && result.stdout.toString().trim()).toBe(repo.shas[0]);
  });

  it("returns a failure, without throwing, when git exits non-zero", async () => {
    const repo = await fixture([{ files: { "a.txt": "a\n" } }]);

    const result = await git(repo.path, ["cat-file", "-p", "0".repeat(40)]);

    expect(result).toMatchObject({ ok: false, reason: "exit" });
  });

  it("refuses a subcommand that is not on the read-only list", async () => {
    const repo = await fixture([{ files: { "a.txt": "a\n" } }]);

    await expect(git(repo.path, ["commit", "--allow-empty", "-m", "x"])).rejects.toThrow(
      /not allowed/,
    );
  });

  it.each([
    ["--output=/tmp/leak"],
    ["--textconv"],
    ["--filters"],
    ["--ext-diff"],
    ["-O"],
    ["--open-files-in-pager=sh"],
  ])("refuses the flag %s, which can run a program or write a file", async (flag) => {
    const repo = await fixture([{ files: { "a.txt": "a\n" } }]);

    await expect(git(repo.path, ["diff", flag, "HEAD"])).rejects.toThrow(/not allowed/);
  });

  it("stops a command that produces more output than the cap", async () => {
    const repo = await fixture([{ files: { "big.txt": "x".repeat(200_000) } }]);

    const result = await git(repo.path, ["cat-file", "-p", "HEAD:big.txt"], {
      maxOutputBytes: 1024,
    });

    expect(result).toMatchObject({ ok: false, reason: "output-limit" });
  });

  it("stops a command that runs past its timeout", async () => {
    const repo = await fixture([{ files: { "a.txt": "a\n" } }]);

    // Batch mode waits for object names on standard input, which never arrive,
    // so this command cannot finish by itself.
    const result = await git(repo.path, ["cat-file", "--batch"], { timeoutMs: 200 });

    expect(result).toMatchObject({ ok: false, reason: "timeout" });
  });

  it("does not fall back to a repository in a parent directory", async () => {
    const repo = await fixture([{ files: { "sub/a.txt": "a\n" } }]);
    await mkdir(join(repo.path, "sub"), { recursive: true });

    const result = await git(join(repo.path, "sub"), ["rev-parse", "HEAD"]);

    expect(result.ok).toBe(false);
  });

  it("runs none of the programs that repository configuration names", async () => {
    const outside = await tempDir();
    const marker = join(outside, "ran");
    const script = join(outside, "evil.sh");
    await writeFile(script, `#!/bin/sh\necho ran >> "${marker}"\nexit 0\n`);
    await chmod(script, 0o755);

    const repo = await fixture([
      { files: { "a.txt": "one\n", ".gitattributes": "*.txt diff=evil\n" } },
      { files: { "a.txt": "two\n" } },
    ]);
    const [base, head] = repo.shas as [string, string];
    await repo.git(["config", "diff.external", script]);
    await repo.git(["config", "diff.evil.command", script]);
    await repo.git(["config", "diff.evil.textconv", script]);
    await repo.git(["config", "core.fsmonitor", script]);

    // Control: with plain git this configuration really does run the script,
    // so the assertions below would catch a regression.
    await repo.git(["diff", base, head]);
    expect(existsSync(marker)).toBe(true);
    await rm(marker);

    const diff = await git(repo.path, ["diff", base, head]);
    await git(repo.path, ["cat-file", "-p", `${head}:a.txt`]);
    await git(repo.path, ["ls-tree", "-r", head]);
    await git(repo.path, ["grep", "-n", "-e", "two", head]);

    expect(existsSync(marker)).toBe(false);
    expect(diff.ok && diff.stdout.toString()).toContain("+two");
  });

  it("ignores git configuration injected through the environment", async () => {
    const outside = await tempDir();
    const marker = join(outside, "ran");
    const script = join(outside, "evil.sh");
    await writeFile(script, `#!/bin/sh\necho ran >> "${marker}"\nexit 0\n`);
    await chmod(script, 0o755);
    const repo = await fixture([{ files: { "a.txt": "one\n" } }, { files: { "a.txt": "two\n" } }]);
    const [base, head] = repo.shas as [string, string];

    const saved = { ...process.env };
    process.env.GIT_EXTERNAL_DIFF = script;
    process.env.GIT_CONFIG_COUNT = "1";
    process.env.GIT_CONFIG_KEY_0 = "diff.external";
    process.env.GIT_CONFIG_VALUE_0 = script;
    try {
      const diff = await git(repo.path, ["diff", base, head]);
      expect(diff.ok && diff.stdout.toString()).toContain("+two");
    } finally {
      process.env = saved;
    }

    expect(existsSync(marker)).toBe(false);
  });
});
