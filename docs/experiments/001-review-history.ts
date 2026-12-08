/**
 * Runs the pipeline over the real history of a repository, one commit at a
 * time, and prints what happened. Used for experiment 001.
 *
 *   node docs/experiments/001-review-history.ts <repository> [commits]
 *
 * Besides the default stages it plugs in one probe: for every line the change
 * set says was added, it reads that line back through the runtime and checks
 * the two agree. A disagreement means the diff intake or the runtime is wrong
 * about real code, and is reported as a finding.
 */
import { execFileSync } from "node:child_process";
import type { Finder } from "../../packages/pipeline/src/review.ts";
import { review } from "../../packages/pipeline/src/review.ts";

const [repoPath = ".", commitsArg = "100"] = process.argv.slice(2);
const wanted = Number(commitsArg);

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repoPath, encoding: "utf8" }).trim();

// Commits with their first parent, newest first. A commit at the edge of a
// shallow clone has no parent here and is left out.
const commits = git("log", "--first-parent", `-n${wanted + 50}`, "--format=%H %P")
  .split("\n")
  .map((line) => line.split(" "))
  .filter((parts) => parts.length >= 2)
  .filter(([, parent]) => {
    try {
      git("cat-file", "-e", `${parent}^{commit}`);
      return true;
    } catch {
      return false;
    }
  })
  .slice(0, wanted);

let linesChecked = 0;
const probe: Finder = {
  name: "line-probe",
  find: async (ctx) => {
    const candidates: unknown[] = [];
    for (const file of ctx.changeSet.files) {
      const added = file.hunks.flatMap((hunk) => hunk.added);
      if (added.length === 0) continue;
      const read = await ctx.runtime.readFile(file.path);
      if (!read.ok || read.binary) {
        candidates.push(mismatch(file.path, 1, `could not read a file with added lines`));
        continue;
      }
      const lines = read.content.split("\n");
      for (const line of added) {
        // A file cut at the read limit cannot be checked past the cut.
        if (line.line > read.totalLines && read.truncated) continue;
        linesChecked++;
        if (lines[line.line - 1] !== line.text) {
          candidates.push(mismatch(file.path, line.line, "the change set and the file disagree"));
          break;
        }
      }
    }
    return { candidates };
  },
};

function mismatch(path: string, line: number, title: string) {
  return {
    category: "probe/line-mismatch",
    severity: "high",
    confidence: 1,
    title,
    explanation: "The line the change set reports as added is not what the runtime reads there.",
    location: { path, line },
  };
}

const runs: Array<{
  commit: string;
  status: string;
  depth: string | null;
  ms: number;
  reviewed: number;
  excluded: string[];
  notReviewed: number;
  findings: string[];
  heldBack: number;
  reasons: string[];
}> = [];
const thrown: string[] = [];

async function run(base: string, head: string): Promise<void> {
  const started = performance.now();
  try {
    const result = await review(
      { repoPath, base, head, gate: { requireVerification: false, maxFindings: 50 } },
      { finders: [probe] },
    );
    runs.push({
      commit: head.slice(0, 10),
      status: result.status,
      depth: result.report.depth,
      ms: performance.now() - started,
      reviewed: result.report.files.reviewed,
      excluded: result.report.files.excluded.map((file) => file.reason),
      notReviewed: result.report.files.notReviewed.length,
      findings: result.findings.map(
        (f) => `${f.category} ${f.location.path}:${f.location.line} ${f.title}`,
      ),
      heldBack: result.heldBack.count,
      reasons: result.report.partialReasons,
    });
  } catch (error) {
    thrown.push(`${head.slice(0, 10)}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

for (const [commit = "", parent = ""] of commits) await run(parent, commit);
const perCommit = runs.length;
// Two wide ranges, to meet the size limit on real code.
const oldest = commits.at(-1)?.[1];
const middle = commits.at(Math.floor(commits.length / 4))?.[1];
const newest = commits[0]?.[0] ?? "HEAD";
if (middle) await run(middle, newest);
if (oldest) await run(oldest, newest);

const tally = (values: string[]) => {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
};
const times = runs
  .slice(0, perCommit)
  .map((r) => r.ms)
  .sort((a, b) => a - b);
const at = (q: number) =>
  Math.round(times[Math.min(times.length - 1, Math.floor(times.length * q))] ?? 0);

console.log(
  JSON.stringify(
    {
      repository: repoPath,
      head: newest.slice(0, 10),
      commitsReviewed: perCommit,
      status: tally(runs.slice(0, perCommit).map((r) => r.status)),
      depth: tally(runs.slice(0, perCommit).map((r) => String(r.depth))),
      ms: { median: at(0.5), p95: at(0.95), max: Math.round(times.at(-1) ?? 0) },
      filesReviewed: runs.slice(0, perCommit).reduce((sum, r) => sum + r.reviewed, 0),
      excluded: tally(runs.slice(0, perCommit).flatMap((r) => r.excluded)),
      addedLinesReadBack: linesChecked,
      findings: runs.flatMap((r) => r.findings.map((f) => `${r.commit} ${f}`)),
      notComplete: runs
        .filter((r) => r.status !== "complete" && r.status !== "skipped")
        .map((r) => `${r.commit} ${r.status}: ${r.reasons.join("; ")}`),
      wideRanges: runs.slice(perCommit).map((r) => ({
        status: r.status,
        depth: r.depth,
        ms: Math.round(r.ms),
        reviewed: r.reviewed,
        excluded: r.excluded.length,
        notReviewed: r.notReviewed,
        findings: r.findings.length,
      })),
      thrown,
    },
    null,
    2,
  ),
);
