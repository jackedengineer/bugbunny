import { z } from "zod";
import { CommitSha, RunStatus } from "./run.ts";

/**
 * The machine-readable last line of a verdict.
 *
 * A script, a CI step or another agent can gate on a review without reading
 * its prose: take the last line of the comment and parse it with
 * `parseResultLine`. Every field is a number, a fixed word or a commit hash,
 * so nothing a model or a repository wrote can appear in it.
 *
 * Read the last line only. The body of a verdict contains text from the code
 * under review, which can include a line made to look like this one.
 */
export const ResultLine = z.object({
  /** Version of this line's format. */
  v: z.literal(1),
  status: RunStatus,
  /** Findings posted, by severity. */
  findings: z.object({
    blocker: z.number().int().min(0),
    high: z.number().int().min(0),
    medium: z.number().int().min(0),
    low: z.number().int().min(0),
  }),
  /** Candidates that were not posted. */
  heldBack: z.number().int().min(0),
  /** The commit that was reviewed. Null when the run failed before it was known. */
  head: CommitSha.nullable(),
});
export type ResultLine = z.infer<typeof ResultLine>;

const OPEN = "<!-- bugbunny-result: ";
const CLOSE = " -->";

/** Writes the line. Throws if the result does not match the schema. */
export function formatResultLine(result: ResultLine): string {
  const parsed = ResultLine.parse(result);
  // Keys are written in a fixed order so the line is stable.
  const ordered = {
    v: parsed.v,
    status: parsed.status,
    findings: {
      blocker: parsed.findings.blocker,
      high: parsed.findings.high,
      medium: parsed.findings.medium,
      low: parsed.findings.low,
    },
    heldBack: parsed.heldBack,
    head: parsed.head,
  };
  return `${OPEN}${JSON.stringify(ordered)}${CLOSE}`;
}

/** Reads the result from the last line of a verdict, or returns null if it is not there. */
export function parseResultLine(verdict: string): ResultLine | null {
  const lastLine = verdict.trimEnd().split("\n").at(-1) ?? "";
  if (!lastLine.startsWith(OPEN) || !lastLine.endsWith(CLOSE)) return null;
  let json: unknown;
  try {
    json = JSON.parse(lastLine.slice(OPEN.length, -CLOSE.length));
  } catch {
    return null;
  }
  const parsed = ResultLine.safeParse(json);
  return parsed.success ? parsed.data : null;
}
