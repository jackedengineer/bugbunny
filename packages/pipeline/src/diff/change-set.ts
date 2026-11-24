/** What changed between two commits, in the form every later stage reads. */

import type { RiskTag } from "./risk.ts";

export type FileStatus = "added" | "modified" | "deleted" | "renamed";

/** What the path is on the head side (or was, for a deletion). */
export type FileKind = "file" | "symlink" | "submodule";

export interface AddedLine {
  /** Line number on the head side, starting at 1. */
  line: number;
  text: string;
}

export interface Hunk {
  baseStart: number;
  baseLines: number;
  headStart: number;
  headLines: number;
  added: AddedLine[];
}

export interface ChangedFile {
  /** Path on the head side. For a deletion, the path that was removed. */
  path: string;
  /** Set for a rename: where the file used to be. */
  oldPath?: string;
  status: FileStatus;
  kind: FileKind;
  binary: boolean;
  modeChanged: boolean;
  addedLines: number;
  removedLines: number;
  /** Why the file is not reviewed. Absent for a file that is. */
  exclusion?: string;
  /** Empty for an excluded file. */
  riskTags: RiskTag[];
  /** True when the change was over the size limit and this file was left out. */
  notReviewed?: boolean;
  /** Empty for binary files, deletions, pure renames and mode-only changes. */
  hunks: Hunk[];
  /** Set when the hunks could not be loaded, so their absence is never silent. */
  hunksUnavailable?: string;
}

export interface ChangeSet {
  /** The commit the change is measured from: the merge base. */
  fromSha: string;
  headSha: string;
  /** In path order. */
  files: ChangedFile[];
}
