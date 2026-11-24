import { afterEach, describe, expect, it } from "vitest";
import { createFixtureRepo, type FixtureRepo } from "../testing/fixture-repo.ts";
import { mergeBase, resolveCommit } from "./refs.ts";

const repos: FixtureRepo[] = [];
async function fixture(...args: Parameters<typeof createFixtureRepo>): Promise<FixtureRepo> {
  const repo = await createFixtureRepo(...args);
  repos.push(repo);
  return repo;
}

afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => repo.cleanup()));
});

const twoCommits = [{ files: { "a.txt": "one\n" } }, { files: { "a.txt": "two\n" } }];

describe("resolveCommit", () => {
  it.each([
    ["a branch name", "main", 1],
    ["HEAD", "HEAD", 1],
    ["a relative ref", "HEAD~1", 0],
  ])("resolves %s to a full commit id", async (_label, ref, index) => {
    const repo = await fixture(twoCommits);

    expect(await resolveCommit(repo.path, ref)).toEqual({ ok: true, sha: repo.shas[index] });
  });

  it("resolves an abbreviated commit id to the full one", async () => {
    const repo = await fixture(twoCommits);
    const short = (repo.shas[0] ?? "").slice(0, 10);

    expect(await resolveCommit(repo.path, short)).toEqual({ ok: true, sha: repo.shas[0] });
  });

  it("reports a ref that does not exist as not found", async () => {
    const repo = await fixture(twoCommits);

    expect(await resolveCommit(repo.path, "no-such-branch")).toMatchObject({
      ok: false,
      reason: "not-found",
    });
  });

  it("reports a ref that names a tree, not a commit, as not found", async () => {
    const repo = await fixture(twoCommits);

    expect(await resolveCommit(repo.path, "HEAD^{tree}")).toMatchObject({
      ok: false,
      reason: "not-found",
    });
  });

  it("rejects a ref that begins with a dash before running git at all", async () => {
    // The path does not exist. If git were run, the failure would be a spawn or
    // exit error, not "invalid".
    const result = await resolveCommit("/nonexistent/repository", "--upload-pack=touch /tmp/x");

    expect(result).toMatchObject({ ok: false, reason: "invalid" });
  });

  it.each([
    ["an empty string", ""],
    ["a space", "main branch"],
    ["a colon path", "HEAD:a.txt"],
    ["a NUL byte", "main\0"],
    ["a newline", "main\nHEAD"],
    ["a range", "main..HEAD"],
    ["a glob", "refs/heads/*"],
  ])("rejects a ref containing %s", async (_label, ref) => {
    const result = await resolveCommit("/nonexistent/repository", ref);

    expect(result).toMatchObject({ ok: false, reason: "invalid" });
  });
});

describe("mergeBase", () => {
  it("returns the commit where two branches diverged", async () => {
    const repo = await fixture([
      { files: { "base.txt": "base\n" } },
      { branch: "feature", files: { "feature.txt": "f\n" } },
      { branch: "main", files: { "main.txt": "m\n" } },
    ]);
    const [fork, feature, main] = repo.shas as [string, string, string];

    expect(await mergeBase(repo.path, main, feature)).toEqual({ ok: true, sha: fork });
  });

  it("returns the older commit when one is an ancestor of the other", async () => {
    const repo = await fixture(twoCommits);
    const [older, newer] = repo.shas as [string, string];

    expect(await mergeBase(repo.path, older, newer)).toEqual({ ok: true, sha: older });
  });

  it("refuses anything that is not a full commit id", async () => {
    const repo = await fixture(twoCommits);

    await expect(mergeBase(repo.path, "main", "HEAD")).rejects.toThrow(/full commit id/);
  });
});
