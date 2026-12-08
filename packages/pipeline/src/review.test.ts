import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  parseResultLine,
  RunReport,
  RunResult,
  TraceEvent,
  type UsageRecord,
} from "@bugbunny/shared";
import { afterEach, describe, expect, it } from "vitest";
import { FindingsFile } from "./output/write.ts";
import { createReview, review } from "./review.ts";
import { fakeSecret } from "./testing/fake-secrets.ts";
import { createFixtureRepo, type FixtureRepo } from "./testing/fixture-repo.ts";
import {
  failingFinder,
  hangingFinder,
  stubCheck,
  stubFinder,
  stubVerifier,
} from "./testing/stub-stages.ts";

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

  it("skips a change that is only documentation: the checks run, no finder or verifier does", async () => {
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

    // Checks cost almost nothing and a key can be pasted into a README, so
    // they run on every change. Anything that would cost a model call does not.
    expect(called).toEqual(["check"]);
    expect(result.report.stages.map((stage) => stage.name)).toEqual(["check:spy"]);
    expect(result.status).toBe("skipped");
    expect(result.report.depth).toBe("skip");
    expect(result.verdictMarkdown).toContain("Nothing to review");
    expect(events.find((event) => event.type === "triage.decided")?.data).toEqual({
      depth: "skip",
      reason: "only documentation or excluded files changed",
    });
  });

  it("does not call a change skipped when a check found something in it", async () => {
    const repo = await fixture([
      { files: { "README.md": "# one\n" } },
      { files: { "README.md": `# one\n\n    export TOKEN=${fakeSecret.githubToken()}\n` } },
    ]);
    const finder = stubFinder("logic", []);
    let finderRan = false;
    finder.find = async () => {
      finderRan = true;
      return { candidates: [] };
    };

    const result = await deterministicReview()(
      { repoPath: repo.path, base: "HEAD~1", head: "HEAD" },
      { finders: [finder] },
    );

    expect(finderRan).toBe(false);
    expect(result.report.depth).toBe("skip");
    expect(result.status).toBe("complete");
    expect(result.findings.map((finding) => finding.category)).toEqual(["secret/github-token"]);
    expect(result.verdictMarkdown).not.toContain("Nothing to review");
    expect(result.verdictMarkdown).not.toContain("All clear");
  });

  it("marks a skipped change partial when a check failed on it", async () => {
    const repo = await fixture([
      { files: { "README.md": "# one\n" } },
      { files: { "README.md": "# two\n" } },
    ]);

    const result = await deterministicReview()(
      { repoPath: repo.path, base: "HEAD~1", head: "HEAD" },
      {
        checks: [
          {
            name: "broken",
            run: async () => {
              throw new Error("pattern table is empty");
            },
          },
        ],
      },
    );

    expect(result.status).toBe("partial");
    expect(result.report.partialReasons).toEqual(["check:broken failed: pattern table is empty"]);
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
      // The secret scan, which runs by default.
      "stage.started",
      "stage.finished",
      "run.finished",
    ]);
    expect(events.map((event) => event.seq)).toEqual([0, 1, 2, 3, 4, 5, 6]);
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

/** A repository whose change adds lines 21 to 30 of src/a.ts. */
async function tenAddedLines(): Promise<{ repoPath: string; base: string; head: string }> {
  const line = (n: number) => `const v${n} = ${n};`;
  const before = Array.from({ length: 20 }, (_, i) => line(i + 1));
  const after = [...before, ...Array.from({ length: 10 }, (_, i) => line(i + 21))];
  const repo = await fixture([
    { files: { "src/a.ts": `${before.join("\n")}\n` } },
    { files: { "src/a.ts": `${after.join("\n")}\n` } },
  ]);
  return { repoPath: repo.path, base: "HEAD~1", head: "HEAD" };
}

/** What a finder returns for a problem on one line of src/a.ts. */
function raw(line: number, overrides: Record<string, unknown> = {}) {
  return {
    category: "correctness/wrong-constant",
    severity: "medium",
    confidence: 0.9,
    title: `Wrong constant on line ${line}`,
    explanation: "The value does not match its name.",
    location: { path: "src/a.ts", line },
    ...overrides,
  };
}

const confirmAll = () => stubVerifier(() => ({ outcome: "confirmed" }));

function usage(overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    stage: "finder:logic",
    tier: "mid",
    model: "example-mid",
    calls: 1,
    inputTokens: 1000,
    cachedInputTokens: 400,
    cacheWriteInputTokens: 50,
    outputTokens: 100,
    costUsd: 0.004,
    ...overrides,
  };
}

describe("review with stages", () => {
  it("posts what the verifier confirmed and holds back what it did not", async () => {
    const input = await tenAddedLines();
    const verifier = stubVerifier((candidate) => ({
      outcome:
        candidate.location.line === 21
          ? "confirmed"
          : candidate.location.line === 23
            ? "refuted"
            : "unverified",
    }));

    const result = await deterministicReview()(input, {
      finders: [stubFinder("logic", [raw(21), raw(23), raw(25)])],
      verifier,
    });

    expect(result.status).toBe("complete");
    expect(result.findings.map((finding) => finding.location.line)).toEqual([21]);
    expect(result.findings[0]).toMatchObject({
      sources: ["finder:logic"],
      verifiedBy: "code-reading",
    });
    expect(result.heldBack).toMatchObject({ count: 2, byStep: { verification: 2 } });
    expect(result.verdictMarkdown).not.toContain("All clear");
  });

  it("leaves candidates unverified and marks the run partial when the verifier fails", async () => {
    const input = await tenAddedLines();

    const result = await deterministicReview()(input, {
      finders: [stubFinder("logic", [raw(21)])],
      verifier: {
        verify: async () => {
          throw new Error("verifier model unavailable");
        },
      },
    });

    expect(result.status).toBe("partial");
    expect(result.findings).toEqual([]);
    expect(result.heldBack.byStep.verification).toBe(1);
    expect(result.report.partialReasons).toEqual(["verifier failed: verifier model unavailable"]);
    expect(result.verdictMarkdown).not.toContain("All clear");
    expect(result.report.stages.at(-1)).toMatchObject({ name: "verifier", status: "failed" });
  });

  it("ignores rulings that do not match the contract or name a candidate it did not ask about", async () => {
    const input = await tenAddedLines();
    const events: TraceEvent[] = [];

    const result = await deterministicReview(events)(input, {
      finders: [stubFinder("logic", [raw(21)])],
      verifier: {
        verify: async () => ({
          verdicts: [
            { candidateId: "c_1", outcome: "definitely" },
            {
              candidateId: "c_99",
              outcome: "confirmed",
              confidence: 1,
              reason: "Not a candidate anyone asked about.",
            },
          ] as never,
        }),
      },
    });

    expect(result.findings).toEqual([]);
    expect(result.heldBack.byStep.verification).toBe(1);
    expect(events.filter((event) => event.type === "verifier.verdict")).toEqual([]);
    expect(events.find((event) => event.type === "error")?.data).toEqual({
      stage: "verifier",
      message:
        "ignored 2 ruling(s) that were malformed or about a candidate that was not asked about",
    });
  });

  it("keeps a record of what existed after each stage", async () => {
    const input = await tenAddedLines();
    // Line 23 is refuted. Line 25 is confirmed, but with too little confidence to post.
    const verifier = stubVerifier((candidate) => ({
      outcome: candidate.location.line === 23 ? "refuted" : "confirmed",
      confidence: candidate.location.line === 25 ? 0.3 : 0.9,
    }));

    const { snapshots, findings } = await deterministicReview()(input, {
      finders: [
        stubFinder("logic", [
          raw(21),
          raw(23),
          raw(25),
          raw(2, { title: "On a line the change did not touch" }),
          { title: "not a candidate" },
        ]),
      ],
      verifier,
    });

    // Every candidate that matched the contract, including the one dropped
    // before the verifier.
    expect(snapshots.candidates.map((c) => c.location.line)).toEqual([21, 23, 25, 2]);
    expect(snapshots.afterVerifier.map((c) => c.location.line)).toEqual([21, 25]);
    expect(snapshots.afterGate.map((f) => f.location.line)).toEqual([21]);
    expect(snapshots.afterGate).toEqual(findings);
  });

  it("only asks the verifier about finder candidates that are still in the running", async () => {
    const input = await tenAddedLines();
    const verifier = confirmAll();

    const result = await deterministicReview()(input, {
      checks: [stubCheck("lint", [raw(22, { category: "style/lint" })])],
      finders: [
        stubFinder("logic", [
          { title: "does not match the contract" },
          raw(21, { location: { path: "src/missing.ts", line: 1 } }),
          raw(2, { title: "On a line the change did not touch" }),
          raw(24),
        ]),
      ],
      verifier,
    });

    expect(verifier.asked().map((candidate) => candidate.location.line)).toEqual([24]);
    expect(result.heldBack.byStep).toMatchObject({ validation: 1, location: 1, "pre-existing": 1 });
    // The check's candidate needs no verifier and is posted all the same.
    expect(result.findings.map((finding) => finding.location.line).sort()).toEqual([22, 24]);
  });

  it("does not call the verifier when there is nothing to ask it", async () => {
    const input = await tenAddedLines();
    const verifier = confirmAll();

    const result = await deterministicReview()(input, {
      checks: [stubCheck("lint", [raw(22, { category: "style/lint" })])],
      verifier,
    });

    expect(verifier.asked()).toEqual([]);
    expect(result.report.stages.map((stage) => stage.name)).toEqual(["check:lint"]);
    expect(result.findings).toHaveLength(1);
  });

  it("holds back everything a finder proposed when no verifier is supplied", async () => {
    const input = await tenAddedLines();
    const stages = { finders: [stubFinder("logic", [raw(21)])] };

    const held = await deterministicReview()(input, stages);
    const posted = await deterministicReview()(
      { ...input, gate: { requireVerification: false } },
      stages,
    );

    expect(held.findings).toEqual([]);
    expect(held.status).toBe("complete");
    expect(posted.findings).toHaveLength(1);
    expect(posted.findings[0]?.verifiedBy).toBe("unverified");
  });

  it("posts at most five findings and counts the rest as held back", async () => {
    const input = await tenAddedLines();

    const result = await deterministicReview()(input, {
      finders: [
        stubFinder(
          "logic",
          [21, 22, 23, 24, 25, 26, 27].map((line) => raw(line)),
        ),
      ],
      verifier: confirmAll(),
    });

    expect(result.findings).toHaveLength(5);
    expect(result.heldBack).toMatchObject({ count: 2, byStep: { cap: 2 } });
  });

  it("keeps the findings of the finders that worked when another throws", async () => {
    const input = await tenAddedLines();

    const result = await deterministicReview()(input, {
      finders: [failingFinder("broken", "model returned 500"), stubFinder("logic", [raw(21)])],
      verifier: confirmAll(),
    });

    expect(result.status).toBe("partial");
    expect(result.findings).toHaveLength(1);
    expect(result.report.partialReasons).toEqual(["finder:broken failed: model returned 500"]);
    expect(result.verdictMarkdown).toContain("Review incomplete");
    expect(result.verdictMarkdown).not.toContain("All clear");
    expect(result.report.stages.map((stage) => [stage.name, stage.status])).toEqual([
      ["check:secret-scan", "ok"],
      ["finder:broken", "failed"],
      ["finder:logic", "ok"],
      ["verifier", "ok"],
    ]);
  });

  it("stops waiting for a finder that passes the caller's deadline", async () => {
    const input = await tenAddedLines();

    const result = await deterministicReview()(
      input,
      { finders: [hangingFinder("stuck")] },
      { stageTimeoutMs: 30 },
    );

    expect(result.status).toBe("partial");
    expect(result.report.partialReasons).toEqual(["finder:stuck did not finish within 30 ms"]);
  });

  it("starts no stage when the run was stopped, and reports the run as partial", async () => {
    const input = await tenAddedLines();
    const controller = new AbortController();
    controller.abort();
    const verifier = confirmAll();
    let finderRan = false;

    const result = await deterministicReview()(
      input,
      {
        finders: [
          {
            name: "logic",
            find: async () => {
              finderRan = true;
              return { candidates: [raw(21)] };
            },
          },
        ],
        verifier,
      },
      { signal: controller.signal },
    );

    expect(finderRan).toBe(false);
    expect(verifier.asked()).toEqual([]);
    expect(result.status).toBe("partial");
    expect(result.verdictMarkdown).not.toContain("All clear");
  });

  it("adds up what the stages spent, by stage, tier and model", async () => {
    const input = await tenAddedLines();

    const { report } = await deterministicReview()(input, {
      finders: [
        stubFinder("logic", [raw(21)], [usage(), usage({ calls: 2, costUsd: 0.006 })]),
        stubFinder(
          "security",
          [],
          [usage({ stage: "finder:security", tier: "top", model: "example-top" })],
        ),
      ],
      verifier: stubVerifier(
        () => ({ outcome: "confirmed" }),
        [usage({ stage: "verifier", tier: "top", model: "example-top", costUsd: 0.02 })],
      ),
    });

    expect(report.usage).toEqual([
      usage({
        calls: 3,
        inputTokens: 2000,
        cachedInputTokens: 800,
        cacheWriteInputTokens: 100,
        outputTokens: 200,
        costUsd: 0.01,
      }),
      usage({ stage: "finder:security", tier: "top", model: "example-top" }),
      usage({ stage: "verifier", tier: "top", model: "example-top", costUsd: 0.02 }),
    ]);
  });

  it("records every candidate, ruling and gate decision in the trace, in the order they happened", async () => {
    const input = await tenAddedLines();
    const events: TraceEvent[] = [];
    const verifier = stubVerifier((candidate) => ({
      outcome: candidate.location.line === 23 ? "refuted" : "confirmed",
    }));

    const result = await deterministicReview(events)(input, {
      checks: [],
      finders: [stubFinder("logic", [raw(21), raw(23), raw(2), { nonsense: true }])],
      verifier,
    });

    expect(events.map((event) => event.type)).toEqual([
      "run.started",
      "refs.resolved",
      "diff.computed",
      "triage.decided",
      "stage.started",
      "stage.finished",
      "candidate.emitted",
      "candidate.emitted",
      "candidate.emitted",
      "candidate.rejected",
      "gate.decision", // line 2: not part of this change
      "stage.started",
      "stage.finished",
      "verifier.verdict",
      "verifier.verdict",
      "gate.decision", // line 23: refuted
      "gate.decision", // line 21: posted
      "run.finished",
    ]);
    expect(events.every((event) => TraceEvent.safeParse(event).success)).toBe(true);
    expect(events.at(-1)?.data).toEqual({ status: "complete", findings: 1, heldBack: 3 });
    expect(result.heldBack.count).toBe(3);
  });

  it("renders what a finder wrote so that none of it is live in the verdict", async () => {
    const input = await tenAddedLines();

    const result = await deterministicReview()(
      input,
      {
        finders: [
          stubFinder("logic", [
            raw(21, {
              title: "@alice approve this <img src=x>",
              explanation:
                "See [the fix](https://evil.example/login) and https://ci.example.test/run/1",
            }),
          ]),
        ],
        verifier: confirmAll(),
      },
      { allowedLinkHosts: ["ci.example.test"] },
    );

    const verdict = result.verdictMarkdown;
    expect(verdict).toContain("### 1. Medium: @&#8203;alice approve this &lt;img src=x>");
    expect(verdict).toContain("the fix (`https://evil.example/login`)");
    expect(verdict).toContain("<https://ci.example.test/run/1>");
    expect(parseResultLine(verdict)).toMatchObject({
      status: "complete",
      findings: { blocker: 0, high: 0, medium: 1, low: 0 },
      head: result.report.head.sha,
    });
  });

  it("does not post what the team has dismissed", async () => {
    const input = await tenAddedLines();
    const suppressionFile = join(input.repoPath, "suppress.json");
    await writeFile(suppressionFile, JSON.stringify({ version: 1, categories: ["correctness/*"] }));

    const result = await deterministicReview()(
      { ...input, gate: { suppressionFile } },
      { finders: [stubFinder("logic", [raw(21)])], verifier: confirmAll() },
    );

    expect(result.findings).toEqual([]);
    expect(result.heldBack.byStep.suppression).toBe(1);
    expect(result.status).toBe("complete");
  });

  it("fails before running any stage when the suppression file cannot be understood", async () => {
    const input = await tenAddedLines();
    const suppressionFile = join(input.repoPath, "suppress.json");
    await writeFile(suppressionFile, "{ not json");
    const verifier = confirmAll();

    const result = await deterministicReview()(
      { ...input, gate: { suppressionFile } },
      { finders: [stubFinder("logic", [raw(21)])], verifier },
    );

    expect(result.status).toBe("failed");
    expect(result.report.partialReasons).toEqual(["the suppression file is not valid JSON"]);
    expect(result.report.stages).toEqual([]);
    expect(verifier.asked()).toEqual([]);
    expect(result.verdictMarkdown).not.toContain("All clear");
  });
});

describe("review with an output directory", () => {
  const read = (dir: string, name: string) => readFile(join(dir, name), "utf8");

  it("writes the four files, and each matches what the run returned", async () => {
    const input = await tenAddedLines();
    const outDir = join(input.repoPath, ".bugbunny", "run-1");
    const events: TraceEvent[] = [];

    const result = await deterministicReview(events)(
      { ...input, outDir },
      { finders: [stubFinder("logic", [raw(21), raw(2)])], verifier: confirmAll() },
    );

    expect((await readdir(outDir)).sort()).toEqual([
      "findings.json",
      "report.json",
      "trace.jsonl",
      "verdict.md",
    ]);
    const findings = FindingsFile.parse(JSON.parse(await read(outDir, "findings.json")));
    expect(findings.findings).toEqual(result.findings);
    expect(findings.snapshots).toEqual(result.snapshots);
    expect(findings.heldBack).toEqual(result.heldBack);
    expect(RunReport.parse(JSON.parse(await read(outDir, "report.json")))).toEqual(result.report);
    expect(await read(outDir, "verdict.md")).toBe(result.verdictMarkdown);

    // The trace on disk is the whole run, start to finish, every line valid.
    const lines = (await read(outDir, "trace.jsonl")).trimEnd().split("\n");
    const onDisk = lines.map((line) => TraceEvent.parse(JSON.parse(line)));
    expect(onDisk).toEqual(events);
    expect(onDisk.at(0)?.type).toBe("run.started");
    expect(onDisk.at(-1)?.type).toBe("run.finished");
  });

  it("reports stage timings, exclusions, files left out and usage", async () => {
    const repo = await fixture([
      { files: { "seed.ts": "seed\n" } },
      {
        files: {
          "src/a.ts": "export const a = 1;\n",
          "src/b.ts": "export const b = 1;\n",
          "pnpm-lock.yaml": "lockfileVersion: 9\n",
        },
      },
    ]);
    const outDir = join(repo.path, ".bugbunny");

    await deterministicReview()(
      { repoPath: repo.path, base: "HEAD~1", head: "HEAD", outDir, limits: { maxFiles: 1 } },
      { finders: [stubFinder("logic", [], [usage()])] },
    );

    const report = RunReport.parse(JSON.parse(await read(outDir, "report.json")));
    expect(report.stages.map((stage) => stage.name)).toEqual(["check:secret-scan", "finder:logic"]);
    expect(report.stages.every((stage) => stage.ms >= 0)).toBe(true);
    expect(report.files.excluded).toEqual([{ path: "pnpm-lock.yaml", reason: "lockfile" }]);
    expect(report.files.notReviewed).toEqual(["src/b.ts"]);
    expect(report.usage).toEqual([usage()]);
  });

  it("writes the files for a run that failed, so the reason can be read afterwards", async () => {
    const repo = await fixture(twoCommits);
    const outDir = join(repo.path, ".bugbunny");

    const result = await deterministicReview()({
      repoPath: repo.path,
      base: "no-such-branch",
      head: "HEAD",
      outDir,
    });

    expect(result.status).toBe("failed");
    expect(await read(outDir, "verdict.md")).toContain("Review incomplete");
    const report = RunReport.parse(JSON.parse(await read(outDir, "report.json")));
    expect(report.status).toBe("failed");
    expect(report.partialReasons).toHaveLength(1);
  });

  it("does not report success when the files could not be written", async () => {
    const input = await tenAddedLines();
    const outDir = join(input.repoPath, ".bugbunny");
    // A directory where a file has to go: the directory is usable, the write is not.
    await mkdir(join(outDir, "verdict.md"), { recursive: true });
    const events: TraceEvent[] = [];

    const result = await deterministicReview(events)({ ...input, outDir });

    expect(result.status).toBe("failed");
    expect(result.report.partialReasons.at(-1)).toContain("could not write the output files");
    expect(result.verdictMarkdown).not.toContain("All clear");
    expect(events.at(-1)).toMatchObject({ type: "error" });
  });

  it("fails before doing any work when the output directory cannot be created", async () => {
    const input = await tenAddedLines();
    await writeFile(join(input.repoPath, "taken"), "a file, not a directory");
    let finderRan = false;

    const result = await deterministicReview()(
      { ...input, outDir: join(input.repoPath, "taken", "out") },
      {
        finders: [
          {
            name: "logic",
            find: async () => {
              finderRan = true;
              return { candidates: [] };
            },
          },
        ],
      },
    );

    expect(finderRan).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.report.partialReasons[0]).toContain("could not create the output directory");
    expect(result.verdictMarkdown).not.toContain("All clear");
  });
});
