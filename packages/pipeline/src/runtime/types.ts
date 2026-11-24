/**
 * The only way a stage touches the repository under review.
 *
 * There are four methods and all of them read. Nothing here writes, runs a
 * process or reaches the network, so an agent given this interface cannot do
 * those things however it is prompted.
 */
export interface Runtime {
  readFile(path: string, options?: ReadOptions): Promise<FileRead>;
  listDir(path: string): Promise<DirListing>;
  glob(pattern: string, options?: { maxResults?: number }): Promise<GlobResult>;
  grep(pattern: string, options?: { glob?: string; maxResults?: number }): Promise<GrepResult>;
}

export interface ReadOptions {
  /** Which side of the change to read. Defaults to the head. */
  ref?: "head" | "base";
  /** First line to return, starting at 1. */
  startLine?: number;
  /** Last line to return, inclusive. */
  endLine?: number;
}

export type RuntimeFailureReason =
  | "invalid-path"
  | "not-found"
  | "not-a-file"
  | "not-a-directory"
  | "submodule"
  | "too-large"
  | "invalid-pattern"
  | "git-failed";

export interface RuntimeFailure {
  ok: false;
  reason: RuntimeFailureReason;
  message: string;
}

export interface FileContent {
  ok: true;
  path: string;
  content: string;
  /** The lines actually returned. `endLine` is `startLine - 1` when there are none. */
  startLine: number;
  endLine: number;
  totalLines: number;
  /** True when the file was larger than the read limit and was cut. */
  truncated: boolean;
  /** True when the content was withheld because the file is not text. */
  binary: boolean;
  /** True when `content` is the link's target path. The link is never followed. */
  isSymlink: boolean;
}

export type FileRead = FileContent | RuntimeFailure;

export interface DirEntry {
  name: string;
  type: "file" | "directory" | "symlink" | "submodule";
}

export type DirListing = { ok: true; path: string; entries: DirEntry[] } | RuntimeFailure;

export type GlobResult = { ok: true; paths: string[]; truncated: boolean } | RuntimeFailure;

export interface GrepHit {
  path: string;
  line: number;
  text: string;
}

export type GrepResult = { ok: true; hits: GrepHit[]; truncated: boolean } | RuntimeFailure;
