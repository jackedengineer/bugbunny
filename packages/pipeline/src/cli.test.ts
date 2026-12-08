import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Finding, parseResultLine, RunResult, type Severity } from "@bugbunny/shared";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./cli.ts";
import { createReview, type Review } from "./review.ts";
import { fakeSecret } from "./testing/fake-secrets.ts";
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

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));

/** Runs the real command in a child process, the way a person or a CI job would. */
function spawn(
  args: string[],
  cwd: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { cwd }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

const clean = () =>
  fixture([
    { files: { "src/a.ts": "export const a = 1;\n" } },
    { files: { "src/a.ts": "export const a = 2;\n" } },
  ]);

const withKey = () =>
  fixture([
    { files: { "src/a.ts": "export const a = 1;\n" } },
    { files: { "src/a.ts": `export const a = "${fakeSecret.githubToken()}";\n` } },
  ]);

describe("the review command, run for real", () => {
  it("prints the verdict, writes the four files and exits 0 for a clean change", async () => {
    const repo = await clean();

    const run = await spawn(
      ["review", "--repo", ".", "--base", "HEAD~1", "--head", "HEAD"],
      repo.path,
    );

    expect(run.code).toBe(0);
    expect(run.stdout).toContain("**All clear.**");
    expect(parseResultLine(run.stdout)?.status).toBe("complete");
    expect((await readdir(join(repo.path, ".bugbunny"))).sort()).toEqual([
      "findings.json",
      "report.json",
      "trace.jsonl",
      "verdict.md",
    ]);
    expect(await readFile(join(repo.path, ".bugbunny", "verdict.md"), "utf8")).toBe(run.stdout);
    expect(run.stderr).toContain(".bugbunny");
  });

  it("exits 1 when the change adds a key", async () => {
    const repo = await withKey();

    const run = await spawn(
      [
        "review",
        "--repo",
        repo.path,
        "--base",
        "HEAD~1",
        "--head",
        "HEAD",
        "--out",
        join(repo.path, "out"),
      ],
      repo.path,
    );

    expect(run.code).toBe(1);
    expect(run.stdout).toContain("### 1. Blocker: GitHub token committed to the repository");
    expect(await readdir(join(repo.path, "out"))).toHaveLength(4);
  });

  it("exits 2 when the run fails", async () => {
    const repo = await clean();

    const run = await spawn(
      ["review", "--repo", ".", "--base", "no-such-branch", "--head", "HEAD"],
      repo.path,
    );

    expect(run.code).toBe(2);
    expect(run.stdout).toContain("**Review incomplete.**");
  });

  it("prints only the result as JSON with --json", async () => {
    const repo = await withKey();

    const run = await spawn(
      ["review", "--repo", ".", "--base", "HEAD~1", "--head", "HEAD", "--json"],
      repo.path,
    );

    expect(run.code).toBe(1);
    const result = RunResult.parse(JSON.parse(run.stdout));
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.category).toBe("secret/github-token");
  });

  it.each([
    ["no command", []],
    ["an unknown command", ["approve"]],
    ["a missing --base", ["review", "--repo", ".", "--head", "HEAD"]],
    ["an unknown option", ["review", "--repo", ".", "--base", "a", "--head", "b", "--force"]],
    [
      "a severity that does not exist",
      ["review", "--repo", ".", "--base", "a", "--head", "b", "--fail-on", "urgent"],
    ],
  ])("exits 2 and explains itself on standard error for %s", async (_label, args) => {
    const repo = await clean();

    const run = await spawn(args, repo.path);

    expect(run.code).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("Usage:");
  });

  it("prints its usage and exits 0 for --help", async () => {
    const repo = await clean();

    const run = await spawn(["--help"], repo.path);

    expect(run.code).toBe(0);
    expect(run.stdout).toContain("Usage:");
    expect(run.stdout).toContain("--fail-on");
  });
});

describe("the exit code", () => {
  const baseReview = createReview({ now: () => new Date(0), newRunId: () => "run_test" });

  /** A review that returns the real result for a clean change, with findings of the given severities added. */
  function reviewFinding(...severities: Severity[]): Review {
    return async (input, stages, options) => {
      const result = await baseReview(input, stages, options);
      const findings: Finding[] = severities.map((severity, i) => ({
        id: `c_${i}`,
        fingerprint: `f${i}`,
        category: "correctness/example",
        severity,
        confidence: 0.9,
        title: "An example",
        explanation: "An example.",
        location: { path: "src/a.ts", line: 1 },
        sources: ["finder:example"],
        verifiedBy: "code-reading",
        evidence: [{ kind: "code-path", summary: "Read it." }],
      }));
      return { ...result, findings };
    };
  }

  async function exitCode(args: string[], reviewFn: Review): Promise<number> {
    const repo = await clean();
    const io = { stdout: () => {}, stderr: () => {}, cwd: repo.path };
    return main(
      ["review", "--repo", ".", "--base", "HEAD~1", "--head", "HEAD", ...args],
      io,
      reviewFn,
    );
  }

  it.each([
    ["nothing found", [], [], 0],
    ["a medium finding, with the default of high", ["medium"], [], 0],
    ["a high finding, with the default of high", ["high"], [], 1],
    ["a blocker, with the default of high", ["low", "blocker"], [], 1],
    ["a high finding when only blockers fail", ["high"], ["--fail-on", "blocker"], 0],
    ["a low finding when anything fails", ["low"], ["--fail-on", "low"], 1],
  ] as Array<[string, Severity[], string[], number]>)(
    "is right for %s",
    async (_label, severities, args, expected) => {
      expect(await exitCode(args, reviewFinding(...severities))).toBe(expected);
    },
  );

  it("is 2 for a failed run, whatever was found", async () => {
    const failing: Review = async (input, stages, options) => ({
      ...(await reviewFinding("low")(input, stages, options)),
      status: "failed",
    });

    expect(await exitCode(["--fail-on", "blocker"], failing)).toBe(2);
  });

  it("passes the suppression file and the allowed link hosts through to the review", async () => {
    let seen: { suppressionFile?: string | undefined; hosts?: readonly string[] | undefined } = {};
    const spy: Review = async (input, stages, options) => {
      seen = { suppressionFile: input.gate?.suppressionFile, hosts: options?.allowedLinkHosts };
      return baseReview(input, stages, options);
    };

    await exitCode(
      [
        "--suppressions",
        "dismissed.json",
        "--link-host",
        "ci.example.test",
        "--link-host",
        "docs.example.test",
      ],
      spy,
    );

    expect(seen.suppressionFile).toMatch(/dismissed\.json$/);
    expect(seen.hosts).toEqual(["ci.example.test", "docs.example.test"]);
  });
});
