import type { Location } from "@bugbunny/shared";
import type { ChangedFile, ChangeSet } from "../diff/change-set.ts";
import type { GateDecision, GateItem, StepResult } from "./types.ts";

/** A citation this many lines from a change still counts as being about it. */
export const PRE_EXISTING_TOLERANCE_LINES = 3;

type Proximity = "touched" | "untouched" | "file-not-changed";

interface LineRange {
  start: number;
  end: number;
}

/** The head-side lines a file's hunks touched. */
function touchedRanges(file: ChangedFile): LineRange[] {
  return file.hunks.map((hunk) =>
    hunk.headLines > 0
      ? { start: hunk.headStart, end: hunk.headStart + hunk.headLines - 1 }
      : // A pure removal adds no line, but the lines either side of the gap are
        // where its effect is, so a deleted check is not read as untouched code.
        { start: Math.max(1, hunk.headStart), end: hunk.headStart + 1 },
  );
}

function proximity(location: Location, changeSet: ChangeSet): Proximity {
  const file = changeSet.files.find((changed) => changed.path === location.path);
  if (!file) return "file-not-changed";
  // Changed, but the hunks are not known (they failed to load, or the file was
  // not loaded for review). Without them nothing can be ruled out.
  if (file.hunks.length === 0 && file.addedLines + file.removedLines > 0) return "touched";

  const first = location.line;
  const last = location.endLine ?? location.line;
  const near = touchedRanges(file).some(
    (range) =>
      first <= range.end + PRE_EXISTING_TOLERANCE_LINES &&
      last >= range.start - PRE_EXISTING_TOLERANCE_LINES,
  );
  return near ? "touched" : "untouched";
}

/**
 * Holds back findings about code the change did not touch (ADR-0006).
 *
 * A reviewer that reads the whole repository will keep finding old problems,
 * and reporting them on every pull request is noise. But a change can also
 * break code elsewhere, so a candidate on untouched code is kept when it names
 * a touched line as its cause. That claim is checked here, not taken on trust.
 */
export function checkPreExisting(
  items: readonly GateItem[],
  changeSet: ChangeSet,
  options: { enabled: boolean },
): StepResult<GateItem> {
  if (!options.enabled) return { kept: [...items], dropped: [] };

  const kept: GateItem[] = [];
  const dropped: GateDecision[] = [];

  for (const item of items) {
    const { location, causedBy } = item.candidate;
    const where = proximity(location, changeSet);
    if (where === "touched") {
      kept.push(item);
      continue;
    }
    if (causedBy && proximity(causedBy, changeSet) === "touched") {
      kept.push(item);
      continue;
    }

    const cited = `${location.path}:${location.line}`;
    const distance =
      where === "file-not-changed"
        ? "a file this change does not touch"
        : `more than ${PRE_EXISTING_TOLERANCE_LINES} lines from anything this change touched`;
    const cause = causedBy
      ? `its stated cause, ${causedBy.path}:${causedBy.line}, is not a line this change touched`
      : "names no changed line as its cause";
    dropped.push({
      candidateId: item.candidate.id,
      step: "pre-existing",
      action: "dropped",
      reason: `cites ${cited}, ${distance}, and ${cause}`,
    });
  }

  return { kept, dropped };
}
