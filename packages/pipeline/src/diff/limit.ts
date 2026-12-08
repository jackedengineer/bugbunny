import type { Limits } from "@bugbunny/shared";
import type { ChangedFile } from "./change-set.ts";
import { HIGH_RISK_TAGS, isProse } from "./risk.ts";

/** Lower is reviewed first. */
function rank(file: ChangedFile): number {
  if (file.riskTags.some((tag) => HIGH_RISK_TAGS.has(tag))) return 0;
  if (file.riskTags.length > 0) return 1;
  // Documentation goes last: there is little in it for a code reviewer, and
  // it must never use up the budget ahead of code.
  return isProse(file.path) ? 3 : 2;
}

/**
 * Decides which files to leave out when a change is too large to review whole.
 *
 * Files are taken in risk order (high-risk paths, then API routes, then other
 * code, then documentation) until either limit is reached. A file that
 * does not fit the remaining line budget is skipped and smaller files after it
 * are still taken, so one huge file cannot crowd out the rest.
 *
 * Excluded and deleted files have nothing to read, so they cost nothing and
 * are never counted or dropped.
 *
 * Returns the paths left out, in path order.
 */
export function overLimit(files: readonly ChangedFile[], limits: Limits): string[] {
  const candidates = files.filter((file) => !file.exclusion && file.status !== "deleted");
  const byRisk = [...candidates].sort(
    (a, b) => rank(a) - rank(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );

  const leftOut: string[] = [];
  let keptFiles = 0;
  let keptLines = 0;
  for (const file of byRisk) {
    const lines = file.addedLines + file.removedLines;
    if (keptFiles < limits.maxFiles && keptLines + lines <= limits.maxChangedLines) {
      keptFiles++;
      keptLines += lines;
    } else {
      leftOut.push(file.path);
    }
  }
  return leftOut.sort();
}
