import { git } from "../git/exec.ts";
import { validatePath } from "./path.ts";
import type { FileRead, ReadOptions, Runtime, RuntimeFailure } from "./types.ts";

export interface GitRuntimeOptions {
  repoPath: string;
  /** The commit under review. */
  headSha: string;
  /** The commit the change is measured from. */
  baseSha: string;
  /** Files larger than this are cut at a line boundary. */
  maxFileBytes?: number;
}

const DEFAULT_MAX_FILE_BYTES = 256 * 1024;
// A blob larger than this is not read at all.
const HARD_READ_LIMIT_BYTES = 32 * 1024 * 1024;
// How much of a file is inspected to decide whether it is text.
const BINARY_SNIFF_BYTES = 8000;

function failure(reason: RuntimeFailure["reason"], message: string): RuntimeFailure {
  return { ok: false, reason, message };
}

/**
 * Reads the repository from git objects at pinned commits (ADR-0005).
 *
 * Nothing here opens a path in the working tree, so what is read is exactly
 * what was committed, and a symlink is only ever a blob holding a path.
 */
export function createGitRuntime(options: GitRuntimeOptions): Pick<Runtime, "readFile"> {
  const { repoPath, headSha, baseSha } = options;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

  async function readFile(input: string, read: ReadOptions = {}): Promise<FileRead> {
    const valid = validatePath(input);
    if (!valid.ok) return failure("invalid-path", valid.message);
    const sha = read.ref === "base" ? baseSha : headSha;

    // "<mode> <type> <object>\t<path>\0", or nothing when the path is not in the tree.
    const entry = await git(repoPath, ["ls-tree", "-z", sha, "--", valid.path]);
    if (!entry.ok) return failure("git-failed", entry.stderr || entry.reason);
    const [meta = ""] = entry.stdout.toString("utf8").split("\t");
    const [mode = "", type = "", object = ""] = meta.split(" ");
    if (object === "") return failure("not-found", `${valid.path} does not exist at this commit`);
    if (type === "commit") return failure("submodule", `${valid.path} is a submodule`);
    if (type === "tree") return failure("not-a-file", `${valid.path} is a directory`);

    const blob = await git(repoPath, ["cat-file", "blob", object], {
      maxOutputBytes: HARD_READ_LIMIT_BYTES,
    });
    if (!blob.ok) {
      return blob.reason === "output-limit"
        ? failure("too-large", `${valid.path} is too large to read`)
        : failure("git-failed", blob.stderr || blob.reason);
    }

    const base = { ok: true as const, path: valid.path, isSymlink: mode === "120000" };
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

  return { readFile };
}
