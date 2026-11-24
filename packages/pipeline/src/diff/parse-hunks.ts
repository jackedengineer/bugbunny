import type { Hunk } from "./change-set.ts";

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Reads the hunks out of the patch for a single file.
 *
 * Only a line that starts with `@@` in the first column is a hunk header.
 * Inside a hunk every content line carries a `+`, `-` or space prefix, so file
 * content that itself looks like diff syntax can never be mistaken for one.
 */
export function parseHunks(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let current: Hunk | undefined;
  let nextHeadLine = 0;

  for (const line of patch.split("\n")) {
    const header = HUNK_HEADER.exec(line);
    if (header) {
      current = {
        baseStart: Number(header[1]),
        // A count that is left out means one line.
        baseLines: header[2] === undefined ? 1 : Number(header[2]),
        headStart: Number(header[3]),
        headLines: header[4] === undefined ? 1 : Number(header[4]),
        added: [],
      };
      nextHeadLine = current.headStart;
      hunks.push(current);
    } else if (current && line.startsWith("+")) {
      current.added.push({ line: nextHeadLine, text: line.slice(1) });
      nextHeadLine++;
    }
    // Anything else is the file header, a removed line, context, or the
    // "\ No newline at end of file" marker: none of it is on the head side.
  }
  return hunks;
}
