import { Limits } from "@review-qa/shared";
import { git } from "../git/exec.ts";
import type { ChangedFile, ChangeSet, FileKind, FileStatus } from "./change-set.ts";
import { exclusionByPath, GENERATED_MARKER, GENERATED_MARKER_MAX_LINE } from "./exclusions.ts";
import { overLimit } from "./limit.ts";
import { parseHunks } from "./parse-hunks.ts";
import { riskTagsFor } from "./risk.ts";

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

// Keeps one search command well under the operating system's argument limit.
const PATHS_PER_SEARCH = 500;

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
 * Finds which of the given files carry a generated-file marker in their first
 * few lines, with one search per batch of paths.
 *
 * If the search fails, nothing is treated as generated: the files are reviewed.
 */
async function findGenerated(
  repoPath: string,
  headSha: string,
  paths: string[],
): Promise<Set<string>> {
  const generated = new Set<string>();
  const prefix = `${headSha}:`;
  for (let start = 0; start < paths.length; start += PATHS_PER_SEARCH) {
    const batch = paths.slice(start, start + PATHS_PER_SEARCH);
    const result = await git(repoPath, [
      "grep",
      "-n",
      "-z",
      "-I",
      "-i",
      "-E",
      "-e",
      GENERATED_MARKER,
      headSha,
      "--",
      ...batch,
    ]);
    if (!result.ok) continue;
    // Each match is "<commit>:<path>\0<line>\0<text>".
    for (const record of result.stdout.toString("utf8").split("\n")) {
      if (!record.startsWith(prefix)) continue;
      const [path = "", line = ""] = record.slice(prefix.length).split("\0");
      if (Number(line) <= GENERATED_MARKER_MAX_LINE) generated.add(path);
    }
  }
  return generated;
}

async function loadHunks(
  repoPath: string,
  fromSha: string,
  headSha: string,
  file: ChangedFile,
): Promise<void> {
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

/**
 * Works out what changed between two commits.
 *
 * The file list comes from NUL-separated output so that no path can confuse
 * the parser. Files are then sorted into those worth reviewing and those that
 * are not, and only the first kind has its hunks loaded.
 */
export async function computeChangeSet(
  repoPath: string,
  fromSha: string,
  headSha: string,
  limits: Limits = Limits.parse({}),
): Promise<ChangeSetResult> {
  const range = ["-M", "-z", fromSha, headSha];
  const [raw, numstat] = await Promise.all([
    git(repoPath, ["diff", "--raw", "--no-abbrev", ...range]),
    git(repoPath, ["diff", "--numstat", ...range]),
  ]);
  if (!raw.ok) return { ok: false, message: `could not list changed files: ${raw.stderr}` };
  if (!numstat.ok) {
    return { ok: false, message: `could not count changed lines: ${numstat.stderr}` };
  }

  const counts = parseNumstat(numstat.stdout.toString("utf8"));
  const files: ChangedFile[] = parseRaw(raw.stdout.toString("utf8")).map((entry) => {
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
      riskTags: [],
      hunks: [],
    };
    const exclusion = exclusionByPath(file);
    if (exclusion) file.exclusion = exclusion;
    return file;
  });

  // A marker can only be read from a file that still exists on the head side.
  const readable = files.filter(
    (file) => !file.exclusion && file.status !== "deleted" && file.kind === "file",
  );
  const generated = await findGenerated(
    repoPath,
    headSha,
    readable.map((file) => file.path),
  );

  for (const file of files) {
    if (generated.has(file.path)) file.exclusion = "generated file";
    if (!file.exclusion) file.riskTags = riskTagsFor(file.path);
  }

  // Decided before any hunk is loaded, so a file that is left out costs nothing.
  const leftOut = new Set(overLimit(files, limits));

  for (const file of files) {
    if (file.exclusion) continue;
    if (leftOut.has(file.path)) {
      file.notReviewed = true;
      continue;
    }
    const hasTextChanges = file.addedLines + file.removedLines > 0;
    if (hasTextChanges && file.status !== "deleted") {
      await loadHunks(repoPath, fromSha, headSha, file);
    }
  }

  return { ok: true, changeSet: { fromSha, headSha, files } };
}
