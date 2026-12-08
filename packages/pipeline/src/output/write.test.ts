import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GATE_STEPS, type GateStep, RunReport, type RunResult, TraceEvent } from "@bugbunny/shared";
import { afterEach, describe, expect, it } from "vitest";
import { FindingsFile, OUTPUT_FILES, prepareOutputDir, writeOutputs } from "./write.ts";

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bugbunny-out-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const sha = "a".repeat(40);
const result: RunResult = {
  runId: "run_test",
  status: "complete",
  findings: [],
  heldBack: {
    count: 0,
    byStep: Object.fromEntries(GATE_STEPS.map((step) => [step, 0])) as Record<GateStep, number>,
  },
  verdictMarkdown: "**All clear.**\n",
  report: {
    runId: "run_test",
    status: "complete",
    startedAt: "2026-12-08T10:00:00.000Z",
    finishedAt: "2026-12-08T10:00:01.000Z",
    base: { ref: "main", sha },
    head: { ref: "HEAD", sha },
    mergeBase: sha,
    depth: "standard",
    stages: [{ name: "check:secret-scan", status: "ok", ms: 3 }],
    files: { reviewed: 1, excluded: [], notReviewed: [] },
    usage: [],
    partialReasons: [],
  },
  snapshots: { candidates: [], afterVerifier: [], afterGate: [] },
};
const trace = [
  {
    v: 1,
    runId: "run_test",
    seq: 0,
    ts: "2026-12-08T10:00:00.000Z",
    type: "run.started",
    data: { repoPath: "/r", base: "main", head: "HEAD" },
  },
  {
    v: 1,
    runId: "run_test",
    seq: 1,
    ts: "2026-12-08T10:00:01.000Z",
    type: "run.finished",
    data: { status: "complete", findings: 0, heldBack: 0 },
  },
]
  .map((event) => `${JSON.stringify(event)}\n`)
  .join("");

describe("writeOutputs", () => {
  it("writes the four files, each of which reads back against its schema", async () => {
    const dir = await tempDir();

    const written = await writeOutputs(dir, result, trace);

    expect(written).toEqual({ ok: true });
    expect((await readdir(dir)).sort()).toEqual([...OUTPUT_FILES].sort());
    const read = (name: string) => readFile(join(dir, name), "utf8");
    expect(FindingsFile.parse(JSON.parse(await read("findings.json")))).toMatchObject({
      runId: "run_test",
      status: "complete",
      findings: [],
    });
    expect(RunReport.parse(JSON.parse(await read("report.json")))).toEqual(result.report);
    expect(await read("verdict.md")).toBe(result.verdictMarkdown);
    const lines = (await read("trace.jsonl")).trimEnd().split("\n");
    expect(lines.map((line) => TraceEvent.parse(JSON.parse(line)).type)).toEqual([
      "run.started",
      "run.finished",
    ]);
  });

  it("keeps the verdict and the report out of findings.json, which have files of their own", async () => {
    const dir = await tempDir();

    await writeOutputs(dir, result, trace);

    const findings = JSON.parse(await readFile(join(dir, "findings.json"), "utf8"));
    expect(Object.keys(findings).sort()).toEqual([
      "findings",
      "heldBack",
      "runId",
      "snapshots",
      "status",
    ]);
  });

  it("replaces the files of an earlier run", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "verdict.md"), "an older verdict");

    await writeOutputs(dir, result, trace);

    expect(await readFile(join(dir, "verdict.md"), "utf8")).toBe(result.verdictMarkdown);
  });

  it("reports a directory it cannot write to, without throwing", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "taken"), "a file, not a directory");

    const written = await writeOutputs(join(dir, "taken"), result, trace);

    expect(written.ok).toBe(false);
    expect(written).toMatchObject({ message: expect.stringContaining("could not write") });
  });
});

describe("prepareOutputDir", () => {
  it("creates the directory, and any above it", async () => {
    const dir = join(await tempDir(), "runs", "42");

    expect(await prepareOutputDir(dir)).toEqual({ ok: true });
    expect(await readdir(dir)).toEqual([]);
  });

  it("is content with a directory that is already there", async () => {
    const dir = await tempDir();

    expect(await prepareOutputDir(dir)).toEqual({ ok: true });
  });

  it("reports a path that cannot be a directory", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "taken"), "a file");

    const prepared = await prepareOutputDir(join(dir, "taken", "below"));

    expect(prepared).toMatchObject({
      ok: false,
      message: expect.stringContaining("output directory"),
    });
  });
});
