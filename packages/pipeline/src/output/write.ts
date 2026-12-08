import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RunResult } from "@bugbunny/shared";

/**
 * The files a run leaves behind, for a person, a script or an eval to read
 * after the process has gone.
 */
export const OUTPUT_FILES = ["findings.json", "verdict.md", "report.json", "trace.jsonl"] as const;

/**
 * `findings.json`: what was posted, what was held back, and what existed
 * after each stage. The verdict and the report have files of their own.
 */
export const FindingsFile = RunResult.pick({
  runId: true,
  status: true,
  findings: true,
  heldBack: true,
  snapshots: true,
});

export type Written = { ok: true } | { ok: false; message: string };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * Makes sure the directory exists. Called before the run starts, so that a
 * path that cannot be written to is found before any work is done.
 */
export async function prepareOutputDir(outDir: string): Promise<Written> {
  try {
    await mkdir(outDir, { recursive: true });
    return { ok: true };
  } catch (error) {
    return { ok: false, message: `could not create the output directory: ${messageOf(error)}` };
  }
}

/** Writes the four files. Never throws: a failure comes back as a message. */
export async function writeOutputs(
  outDir: string,
  result: RunResult,
  traceJsonl: string,
): Promise<Written> {
  const files: Record<(typeof OUTPUT_FILES)[number], string> = {
    "findings.json": json(FindingsFile.parse(result)),
    "verdict.md": result.verdictMarkdown,
    "report.json": json(result.report),
    "trace.jsonl": traceJsonl,
  };
  try {
    await mkdir(outDir, { recursive: true });
    for (const name of OUTPUT_FILES) await writeFile(join(outDir, name), files[name]);
    return { ok: true };
  } catch (error) {
    return { ok: false, message: `could not write the output files: ${messageOf(error)}` };
  }
}
