import { git } from "../git/exec.ts";
import type { ChangedFile, ChangeSet, FileKind, FileStatus } from "./change-set.ts";
import { parseHunks } from "./parse-hunks.ts";

export type ChangeSetResult = { ok: true; changeSet: ChangeSet } | { ok: false; message: string };

interface RawEntry {
  status: FileStatus;
  path: string;
  oldPath?: string;
  oldMode: string;
  newMode: string;
}

interface LineCounts {
  added: number;
  removed: number;
  binary: boolean;
}

const STATUS_BY_LETTER: Record<string, FileStatus> = {
  A: "added",
  D: "deleted",
  R: "renamed",
};

function kindOf(mode: string): FileKind {
  if (mode === "120000") return "symlink";
  if (mode === "160000") return "submodule";
  return "file";
}

/**
 * Parses `git diff --raw -z`. Paths are NUL-terminated and never quoted, so
 * spaces, quotes and non-ASCII characters come through exactly.
 */
function parseRaw(output: string): RawEntry[] {
  const tokens = output.split("\0");
  const entries: RawEntry[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const meta = tokens[index] ?? "";
    if (!meta.startsWith(":")) continue;
    const [oldMode = "", newMode = "", , , statusField = ""] = meta.slice(1).split(" ");
    const letter = statusField.charAt(0);
    // Anything that is not an add, delete or rename (a content or type change) is a modification.
    const status = STATUS_BY_LETTER[letter] ?? "modified";
    if (letter === "R" || letter === "C") {
      const oldPath = tokens[++index] ?? "";
      const path = tokens[++index] ?? "";
      entries.push({ status, path, oldPath, oldMode, newMode });
    } else {
      entries.push({ status, path: tokens[++index] ?? "", oldMode, newMode });
    }
  }
  return entries;
}

/** Parses `git diff --numstat -z` into line counts keyed by head-side path. */
function parseNumstat(output: string): Map<string, LineCounts> {
  const tokens = output.split("\0");
  const counts = new Map<string, LineCounts>();
  for (let index = 0; index < tokens.length; index++) {
    const [added, removed, inlinePath] = (tokens[index] ?? "").split("\t");
    if (added === undefined || removed === undefined || inlinePath === undefined) continue;
    let path = inlinePath;
    if (inlinePath === "") {
      // A rename leaves the path empty here and follows with the old and new paths.
      index += 2;
      path = tokens[index] ?? "";
    }
    counts.set(path, {
      // Git prints "-" for both counts when the file is binary.
      binary: added === "-",
      added: added === "-" ? 0 : Number(added),
      removed: removed === "-" ? 0 : Number(removed),
    });
  }
  return counts;
}

/**
 * Works out what changed between two commits.
 *
 * The file list comes from NUL-separated output so that no path can confuse
 * the parser; the hunks come from one small diff per file, so a file that will
 * not be reviewed costs nothing.
 */
export async function computeChangeSet(
  repoPath: string,
  fromSha: string,
  headSha: string,
): Promise<ChangeSetResult> {
  const range = ["-M", "-z", fromSha, headSha];
  const [raw, numstat] = await Promise.all([
    git(repoPath, ["diff", "--raw", "--no-abbrev", ...range]),
    git(repoPath, ["diff", "--numstat", ...range]),
  ]);
  if (!raw.ok) return { ok: false, message: `could not list changed files: ${raw.stderr}` };
  if (!numstat.ok)
    return { ok: false, message: `could not count changed lines: ${numstat.stderr}` };

  const counts = parseNumstat(numstat.stdout.toString("utf8"));
  const files: ChangedFile[] = [];

  for (const entry of parseRaw(raw.stdout.toString("utf8"))) {
    const lines = counts.get(entry.path) ?? { added: 0, removed: 0, binary: false };
    const file: ChangedFile = {
      path: entry.path,
      ...(entry.oldPath === undefined ? {} : { oldPath: entry.oldPath }),
      status: entry.status,
      kind: kindOf(entry.status === "deleted" ? entry.oldMode : entry.newMode),
      binary: lines.binary,
      modeChanged:
        entry.status !== "added" && entry.status !== "deleted" && entry.oldMode !== entry.newMode,
      addedLines: lines.added,
      removedLines: lines.removed,
      hunks: [],
    };

    const hasTextChanges = !file.binary && file.addedLines + file.removedLines > 0;
    if (hasTextChanges && file.status !== "deleted" && file.kind !== "submodule") {
      // Both paths are given for a rename so git still pairs them up.
      const paths = file.oldPath === undefined ? [file.path] : [file.oldPath, file.path];
      const patch = await git(repoPath, [
        "diff",
        "--unified=0",
        "--no-color",
        "-M",
        fromSha,
        headSha,
        "--",
        ...paths,
      ]);
      if (patch.ok) file.hunks = parseHunks(patch.stdout.toString("utf8"));
      else file.hunksUnavailable = patch.reason;
    }
    files.push(file);
  }

  return { ok: true, changeSet: { fromSha, headSha, files } };
}
