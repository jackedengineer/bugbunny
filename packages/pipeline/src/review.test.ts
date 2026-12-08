import { RunResult, TraceEvent } from "@bugbunny/shared";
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

const twoCommits = [{ files: { "a.ts": "one\n" } }, { files: { "a.ts": "two\n" } }];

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
      { files: { "base.ts": "base\n" } },
      { branch: "feature", files: { "feature.ts": "f\n" } },
      { branch: "main", files: { "main.ts": "m\n" } },
    ]);
    const [fork, feature, main] = repo.shas;

    const { report } = await review({ repoPath: repo.path, base: "main", head: "feature" });

    expect(report.base).toEqual({ ref: "main", sha: main });
    expect(report.head).toEqual({ ref: "feature", sha: feature });
    expect(report.mergeBase).toBe(fork);
  });

  it("counts the files changed between the merge base and the head", async () => {
    const repo = await fixture([
      { files: { "base.ts": "base\n" } },
      { branch: "feature", files: { "feature.ts": "f\n", "other.ts": "o\n" } },
      { branch: "main", files: { "main-only.ts": "m\n" } },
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
      { files: { "seed.ts": "seed\n" } },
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
      { files: { "seed.ts": "seed\n" } },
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

  it("skips a change that is only documentation, and calls no stage at all", async () => {
    const repo = await fixture([
      { files: { "README.md": "# one\n" } },
      { files: { "README.md": "# two\n", "docs/guide.md": "guide\n" } },
    ]);
    const called: string[] = [];
    const events: TraceEvent[] = [];

    const result = await deterministicReview(events)(
      { repoPath: repo.path, base: "HEAD~1", head: "HEAD" },
      {
        checks: [
          {
            name: "spy",
            run: async () => {
              called.push("check");
              return { candidates: [] };
            },
          },
        ],
        finders: [
          {
            name: "spy",
            find: async () => {
              called.push("finder");
              return { candidates: [] };
            },
          },
        ],
        verifier: {
          verify: async () => {
            called.push("verifier");
            return { verdicts: [] };
          },
        },
      },
    );

    expect(called).toEqual([]);
    expect(result.status).toBe("skipped");
    expect(result.report.depth).toBe("skip");
    expect(result.verdictMarkdown).toContain("Nothing to review");
    expect(events.find((event) => event.type === "triage.decided")?.data).toEqual({
      depth: "skip",
      reason: "only documentation or excluded files changed",
    });
  });

  it.each([
    ["ordinary code", "standard", "src/components/Button.tsx"],
    ["a high-risk path", "deep", "src/auth/login.ts"],
  ])("records %s as needing a %s review", async (_label, depth, path) => {
    const repo = await fixture([{ files: { "seed.ts": "seed\n" } }, { files: { [path]: "x\n" } }]);

    const { report } = await deterministicReview()({
      repoPath: repo.path,
      base: "HEAD~1",
      head: "HEAD",
    });

    expect(report.depth).toBe(depth);
  });

  it("uses a triage stage supplied by the caller", async () => {
    const repo = await fixture(twoCommits);

    const { report } = await deterministicReview()(
      { repoPath: repo.path, base: "HEAD~1", head: "HEAD" },
      { triage: { decide: async () => ({ depth: "deep", reason: "the caller said so" }) } },
    );

    expect(report.depth).toBe("deep");
  });

  it("falls back to the rules when a supplied triage stage throws", async () => {
    const repo = await fixture(twoCommits);
    const events: TraceEvent[] = [];

    const { report } = await deterministicReview(events)(
      { repoPath: repo.path, base: "HEAD~1", head: "HEAD" },
      {
        triage: {
          decide: async () => {
            throw new Error("triage model unavailable");
          },
        },
      },
    );

    expect(report.depth).toBe("standard");
    expect(events.find((event) => event.type === "error")?.data).toMatchObject({
      stage: "triage",
      message: "triage model unavailable",
    });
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
      "triage.decided",
      "run.finished",
    ]);
    expect(events.map((event) => event.seq)).toEqual([0, 1, 2, 3, 4]);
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
