import type { Candidate } from "@bugbunny/shared";
import type { FileRead, Runtime } from "../runtime/types.ts";
import type { GateDecision, GateItem, StepResult } from "./types.ts";

function drop(candidate: Candidate, reason: string): GateDecision {
  return { candidateId: candidate.id, step: "location", action: "dropped", reason };
}

/**
 * Drops candidates that cite a file or line which is not there.
 *
 * A model can describe a bug convincingly at a location that does not exist.
 * Checking the citation against the commit is the cheapest proof there is, so
 * it runs first. The cited text is kept for the steps that follow.
 */
export async function checkLocations(
  candidates: readonly Candidate[],
  runtime: Pick<Runtime, "readFile">,
): Promise<StepResult<GateItem>> {
  // One read per file, however many candidates cite it.
  const reads = new Map<string, Promise<FileRead>>();
  const read = (path: string): Promise<FileRead> => {
    let pending = reads.get(path);
    if (!pending) {
      pending = runtime.readFile(path);
      reads.set(path, pending);
    }
    return pending;
  };

  const kept: GateItem[] = [];
  const dropped: GateDecision[] = [];

  for (const candidate of candidates) {
    const { path, line } = candidate.location;
    const lastLine = candidate.location.endLine ?? line;
    const file = await read(path);

    if (!file.ok) {
      dropped.push(
        drop(
          candidate,
          file.reason === "not-found"
            ? `cites ${path}, which does not exist at the head commit`
            : `cites ${path}, which cannot be read: ${file.message}`,
        ),
      );
      continue;
    }
    if (file.binary) {
      dropped.push(drop(candidate, `cites ${path}, which is a binary file`));
      continue;
    }
    if (lastLine > file.totalLines) {
      if (file.truncated) {
        // The file was cut at the read limit, so a line beyond the cut may
        // well exist. It cannot be checked, and is not dropped for that.
        kept.push({ candidate, citedText: "" });
        continue;
      }
      const cited = line > file.totalLines ? line : lastLine;
      dropped.push(
        drop(candidate, `cites line ${cited}, but ${path} has ${file.totalLines} lines`),
      );
      continue;
    }

    const lines = file.content.split("\n");
    kept.push({ candidate, citedText: lines.slice(line - 1, lastLine).join("\n") });
  }

  return { kept, dropped };
}
