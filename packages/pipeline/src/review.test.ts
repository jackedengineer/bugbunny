import { RunResult, TraceEvent } from "@review-qa/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createReview, review } from "./review.ts";
import { createFixtureRepo, type FixtureRepo } from "./testing/fixture-repo.ts";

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

function deterministicReview(events: TraceEvent[] = []) {
  let tick = 0;
  return createReview({
    now: () => new Date(Date.UTC(2026, 10, 24, 10, 0, tick++)),
    newRunId: () => "run_test",
    onEvent: (event) => events.push(event),
  });
}

describe("review", () => {
  it("returns a valid, complete, empty result for a repository and two refs", async () => {
    const repo = await fixture(twoCommits);

    const result = await review({ repoPath: repo.path, base: "HEAD~1", head: "HEAD" });

    expect(RunResult.safeParse(result).success).toBe(true);
    expect(result.status).toBe("complete");
    expect(result.findings).toEqual([]);
    expect(result.verdictMarkdown).toContain("All clear");
  });

  it("reports the commits it resolved and where the change started from", async () => {
    const repo = await fixture([
      { files: { "base.txt": "base\n" } },
      { branch: "feature", files: { "feature.txt": "f\n" } },
      { branch: "main", files: { "main.txt": "m\n" } },
    ]);
    const [fork, feature, main] = repo.shas;

    const { report } = await review({ repoPath: repo.path, base: "main", head: "feature" });

    expect(report.base).toEqual({ ref: "main", sha: main });
    expect(report.head).toEqual({ ref: "feature", sha: feature });
    expect(report.mergeBase).toBe(fork);
  });

  it("counts the files changed between the merge base and the head", async () => {
    const repo = await fixture([
      { files: { "base.txt": "base\n" } },
      { branch: "feature", files: { "feature.txt": "f\n", "other.txt": "o\n" } },
      { branch: "main", files: { "main-only.txt": "m\n" } },
    ]);
    const events: TraceEvent[] = [];

    const { report } = await deterministicReview(events)({
      repoPath: repo.path,
      base: "main",
      head: "feature",
    });

    // Two files changed on the feature branch. The file added to main after
    // the fork is not part of this change.
    expect(report.files.reviewed).toBe(2);
    expect(events.find((event) => event.type === "diff.computed")?.data).toMatchObject({
      files: 2,
    });
  });

  it("lists excluded files in the report with the reason, and does not count them as reviewed", async () => {
    const repo = await fixture([
      { files: { "seed.txt": "seed\n" } },
      { files: { "src/a.ts": "a\n", "pnpm-lock.yaml": "lockfileVersion: 9\n" } },
    ]);
    const events: TraceEvent[] = [];

    const { report } = await deterministicReview(events)({
      repoPath: repo.path,
      base: "HEAD~1",
      head: "HEAD",
    });

    expect(report.files.excluded).toEqual([{ path: "pnpm-lock.yaml", reason: "lockfile" }]);
    expect(report.files.reviewed).toBe(1);
    expect(events.find((event) => event.type === "diff.computed")?.data).toEqual({
      files: 2,
      reviewable: 1,
      excluded: 1,
      notReviewed: 0,
    });
  });

  it("marks the run partial and names the files left out when the change is over the limit", async () => {
    const repo = await fixture([
      { files: { "seed.txt": "seed\n" } },
      { files: { "a.ts": "a\n", "b.ts": "b\n", "src/auth/login.ts": "login\n" } },
    ]);

    const result = await deterministicReview()({
      repoPath: repo.path,
      base: "HEAD~1",
      head: "HEAD",
      limits: { maxFiles: 1 },
    });

    expect(result.status).toBe("partial");
    expect(result.report.files).toMatchObject({ reviewed: 1, notReviewed: ["a.ts", "b.ts"] });
    expect(result.verdictMarkdown).not.toContain("All clear");
    expect(result.verdictMarkdown).toContain("a.ts");
    expect(result.verdictMarkdown).toContain("b.ts");
  });

  it("takes its run id and timestamps from the injected dependencies", async () => {
    const repo = await fixture(twoCommits);

    const result = await deterministicReview()({
      repoPath: repo.path,
      base: "HEAD~1",
      head: "HEAD",
    });

    expect(result.runId).toBe("run_test");
    expect(result.report.startedAt).toBe("2026-11-24T10:00:00.000Z");
    expect(result.report.finishedAt > result.report.startedAt).toBe(true);
  });

  it("emits a start, a resolution and a finish event, in order, all valid", async () => {
    const repo = await fixture(twoCommits);
    const events: TraceEvent[] = [];

    await deterministicReview(events)({ repoPath: repo.path, base: "HEAD~1", head: "HEAD" });

    expect(events.map((event) => event.type)).toEqual([
      "run.started",
      "refs.resolved",
      "diff.computed",
      "run.finished",
    ]);
    expect(events.map((event) => event.seq)).toEqual([0, 1, 2, 3]);
    expect(events.every((event) => TraceEvent.safeParse(event).success)).toBe(true);
  });

  it.each([
    ["does not exist", "no-such-branch"],
    ["begins with a dash", "--output=/tmp/x"],
  ])("fails without throwing, and never says all clear, when a ref %s", async (_label, ref) => {
    const repo = await fixture(twoCommits);
    const events: TraceEvent[] = [];

    const result = await deterministicReview(events)({
      repoPath: repo.path,
      base: ref,
      head: "HEAD",
    });

    expect(RunResult.safeParse(result).success).toBe(true);
    expect(result.status).toBe("failed");
    expect(result.verdictMarkdown).not.toContain("All clear");
    expect(result.verdictMarkdown).toContain("Review incomplete");
    expect(result.report.partialReasons).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "run.finished", data: { status: "failed" } });
  });

  it("fails when the path is not a git repository", async () => {
    const result = await review({
      repoPath: "/nonexistent/repository",
      base: "main",
      head: "HEAD",
    });

    expect(result.status).toBe("failed");
    expect(result.verdictMarkdown).not.toContain("All clear");
  });

  it("throws on input that does not match the contract", async () => {
    await expect(review({ repoPath: "", base: "main", head: "HEAD" })).rejects.toThrow();
  });
});
