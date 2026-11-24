import { git } from "../git/exec.ts";
import { compileGlob } from "./glob.ts";
import { hasControlCharacter, validatePath } from "./path.ts";
import type {
  DirEntry,
  DirListing,
  FileRead,
  GlobResult,
  GrepHit,
  GrepResult,
  ReadOptions,
  Runtime,
  RuntimeFailure,
} from "./types.ts";

export interface GitRuntimeOptions {
  repoPath: string;
  /** The commit under review. */
  headSha: string;
  /** The commit the change is measured from. */
  baseSha: string;
  /** Files larger than this are cut at a line boundary. */
  maxFileBytes?: number;
  /** A search that runs longer than this is stopped. */
  searchTimeoutMs?: number;
}

const DEFAULT_MAX_FILE_BYTES = 256 * 1024;
// A blob larger than this is not read at all.
const HARD_READ_LIMIT_BYTES = 32 * 1024 * 1024;
// How much of a file is inspected to decide whether it is text.
const BINARY_SNIFF_BYTES = 8000;

const DEFAULT_SEARCH_TIMEOUT_MS = 10_000;
const SEARCH_OUTPUT_LIMIT_BYTES = 16 * 1024 * 1024;
const MAX_SEARCH_PATTERN_LENGTH = 1000;
const MAX_HIT_TEXT_LENGTH = 500;
// Keeps one search command well under the operating system's argument limit.
const PATHS_PER_SEARCH = 500;

const GLOB_RESULTS = { default: 500, max: 5000 };
const GREP_RESULTS = { default: 200, max: 1000 };

function failure(reason: RuntimeFailure["reason"], message: string): RuntimeFailure {
  return { ok: false, reason, message };
}

function clamp(value: number | undefined, limits: { default: number; max: number }): number {
  return Math.min(Math.max(1, Math.trunc(value ?? limits.default)), limits.max);
}

interface TreeEntry {
  mode: string;
  type: string;
  object: string;
  name: string;
}

/** Parses `git ls-tree -z` records: "<mode> <type> <object>\t<name>". */
function parseTree(output: string): TreeEntry[] {
  return output
    .split("\0")
    .filter((record) => record !== "")
    .map((record) => {
      const tab = record.indexOf("\t");
      const [mode = "", type = "", object = ""] = record.slice(0, tab).split(" ");
      return { mode, type, object, name: record.slice(tab + 1) };
    });
}

function entryType(entry: TreeEntry): DirEntry["type"] {
  if (entry.type === "tree") return "directory";
  if (entry.type === "commit") return "submodule";
  return entry.mode === "120000" ? "symlink" : "file";
}

/**
 * Reads the repository from git objects at pinned commits (ADR-0005).
 *
 * Nothing here opens a path in the working tree, so what is read is exactly
 * what was committed, and a symlink is only ever a blob holding a path.
 */
export function createGitRuntime(options: GitRuntimeOptions): Runtime {
  const { repoPath, headSha, baseSha } = options;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const searchTimeoutMs = options.searchTimeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;

  /** The tree entry for one path at a commit, or null when it is not there. */
  async function lookup(sha: string, path: string): Promise<TreeEntry | null | RuntimeFailure> {
    const result = await git(repoPath, ["ls-tree", "-z", sha, "--", path]);
    if (!result.ok) return failure("git-failed", result.stderr || result.reason);
    return parseTree(result.stdout.toString("utf8"))[0] ?? null;
  }

  // The commit never changes, so the list of tracked paths is fetched once.
  let trackedPaths: Promise<string[] | RuntimeFailure> | undefined;
  function listTracked(): Promise<string[] | RuntimeFailure> {
    trackedPaths ??= git(repoPath, ["ls-tree", "-r", "-z", "--name-only", headSha]).then(
      (result) =>
        result.ok
          ? result.stdout
              .toString("utf8")
              .split("\0")
              .filter((path) => path !== "")
          : failure("git-failed", result.stderr || result.reason),
    );
    return trackedPaths;
  }

  async function readFile(input: string, read: ReadOptions = {}): Promise<FileRead> {
    const valid = validatePath(input);
    if (!valid.ok) return failure("invalid-path", valid.message);

    const entry = await lookup(read.ref === "base" ? baseSha : headSha, valid.path);
    if (entry === null) {
      return failure("not-found", `${valid.path} does not exist at this commit`);
    }
    if ("ok" in entry) return entry;
    if (entry.type === "commit") return failure("submodule", `${valid.path} is a submodule`);
    if (entry.type === "tree") return failure("not-a-file", `${valid.path} is a directory`);

    const blob = await git(repoPath, ["cat-file", "blob", entry.object], {
      maxOutputBytes: HARD_READ_LIMIT_BYTES,
    });
    if (!blob.ok) {
      return blob.reason === "output-limit"
        ? failure("too-large", `${valid.path} is too large to read`)
        : failure("git-failed", blob.stderr || blob.reason);
    }

    const base = { ok: true as const, path: valid.path, isSymlink: entry.mode === "120000" };
    if (blob.stdout.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      return {
        ...base,
        content: "",
        startLine: 1,
        endLine: 0,
        totalLines: 0,
        truncated: false,
        binary: true,
      };
    }

    let bytes = blob.stdout;
    const truncated = bytes.length > maxFileBytes;
    if (truncated) {
      const cut = bytes.subarray(0, maxFileBytes);
      const lastNewline = cut.lastIndexOf(0x0a);
      // Cut on a line boundary where there is one, so no line is returned in part.
      bytes = lastNewline === -1 ? cut : cut.subarray(0, lastNewline + 1);
    }
    const text = bytes.toString("utf8");

    const endsWithNewline = text.endsWith("\n");
    const lines = text.split("\n");
    if (endsWithNewline) lines.pop();
    const totalLines = text === "" ? 0 : lines.length;

    const startLine = Math.max(1, read.startLine ?? 1);
    const endLine = Math.min(totalLines, read.endLine ?? totalLines);
    const wholeFile = startLine === 1 && endLine === totalLines;
    const selected = lines.slice(startLine - 1, endLine);
    const selectionEndsLine = endLine < totalLines || endsWithNewline;
    const content = wholeFile
      ? text
      : selected.length === 0
        ? ""
        : `${selected.join("\n")}${selectionEndsLine ? "\n" : ""}`;

    return {
      ...base,
      content,
      startLine,
      endLine: Math.max(endLine, startLine - 1),
      totalLines,
      truncated,
      binary: false,
    };
  }

  async function listDir(input: string): Promise<DirListing> {
    const valid = validatePath(input, { allowRoot: true });
    if (!valid.ok) return failure("invalid-path", valid.message);

    let tree = headSha;
    if (valid.path !== "") {
      const entry = await lookup(headSha, valid.path);
      if (entry === null) {
        return failure("not-found", `${valid.path} does not exist at this commit`);
      }
      if ("ok" in entry) return entry;
      if (entry.type !== "tree") {
        return failure("not-a-directory", `${valid.path} is not a directory`);
      }
      tree = entry.object;
    }

    const listing = await git(repoPath, ["ls-tree", "-z", tree]);
    if (!listing.ok) return failure("git-failed", listing.stderr || listing.reason);
    const entries = parseTree(listing.stdout.toString("utf8")).map((entry) => ({
      name: entry.name,
      type: entryType(entry),
    }));
    return { ok: true, path: valid.path, entries };
  }

  async function glob(pattern: string, opts: { maxResults?: number } = {}): Promise<GlobResult> {
    const compiled = compileGlob(pattern);
    if (!compiled.ok) return failure("invalid-pattern", compiled.message);
    const tracked = await listTracked();
    if (!Array.isArray(tracked)) return tracked;

    const limit = clamp(opts.maxResults, GLOB_RESULTS);
    const matched = tracked.filter((path) => compiled.test(path));
    return { ok: true, paths: matched.slice(0, limit), truncated: matched.length > limit };
  }

  async function grep(
    pattern: string,
    opts: { glob?: string; maxResults?: number } = {},
  ): Promise<GrepResult> {
    if (pattern === "") return failure("invalid-pattern", "pattern is empty");
    if (pattern.length > MAX_SEARCH_PATTERN_LENGTH || hasControlCharacter(pattern)) {
      return failure("invalid-pattern", "pattern is too long or contains a control character");
    }

    // With a glob, the files are chosen here and passed as literal paths. Git
    // is never given a pattern to expand.
    let batches: Array<string[] | null> = [null];
    if (opts.glob !== undefined) {
      const selected = await glob(opts.glob, { maxResults: GLOB_RESULTS.max });
      if (!selected.ok) return selected;
      batches = [];
      for (let start = 0; start < selected.paths.length; start += PATHS_PER_SEARCH) {
        batches.push(selected.paths.slice(start, start + PATHS_PER_SEARCH));
      }
    }

    const limit = clamp(opts.maxResults, GREP_RESULTS);
    const prefix = `${headSha}:`;
    const hits: GrepHit[] = [];
    let truncated = false;

    for (const batch of batches) {
      const result = await git(
        repoPath,
        // "-e" marks the next argument as the pattern, so it can never be read as an option.
        [
          "grep",
          "-n",
          "-z",
          "-I",
          "-E",
          "--no-color",
          "-e",
          pattern,
          headSha,
          ...(batch ? ["--", ...batch] : []),
        ],
        { timeoutMs: searchTimeoutMs, maxOutputBytes: SEARCH_OUTPUT_LIMIT_BYTES },
      );
      if (!result.ok) {
        // Exit code 1 only means nothing matched.
        if (result.reason === "exit" && result.exitCode === 1) continue;
        if (result.reason === "exit") return failure("invalid-pattern", result.stderr.trim());
        if (result.reason === "timeout") return failure("git-failed", "the search timed out");
        if (result.reason === "output-limit") {
          return failure("too-large", "the search matched too much; narrow the pattern or glob");
        }
        return failure("git-failed", result.stderr || result.reason);
      }

      // Each match is "<commit>:<path>\0<line>\0<text>".
      for (const record of result.stdout.toString("utf8").split("\n")) {
        if (!record.startsWith(prefix)) continue;
        if (hits.length === limit) {
          truncated = true;
          break;
        }
        const [path = "", line = "", ...rest] = record.slice(prefix.length).split("\0");
        const text = rest.join("\0");
        hits.push({
          path,
          line: Number(line),
          text:
            text.length > MAX_HIT_TEXT_LENGTH
              ? `${text.slice(0, MAX_HIT_TEXT_LENGTH)} [cut]`
              : text,
        });
      }
      if (truncated) break;
    }

    return { ok: true, hits, truncated };
  }

  return { readFile, listDir, glob, grep };
}
