import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";

/**
 * The only place this module starts a process.
 *
 * A repository under review is untrusted input, and git will happily run
 * programs named in its configuration. Every call therefore goes through
 * here, with a fixed set of read-only subcommands, a locked-down environment
 * and flags that switch off the ways git executes external programs.
 */

export type GitResult =
  | { ok: true; stdout: Buffer }
  | {
      ok: false;
      reason: "exit" | "timeout" | "output-limit" | "spawn";
      exitCode: number | null;
      stderr: string;
    };

export interface GitOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Plumbing that only reads. Nothing here writes to the repository or the disk. */
const READ_ONLY_SUBCOMMANDS = new Set([
  "rev-parse",
  "merge-base",
  "diff",
  "cat-file",
  "ls-tree",
  "grep",
]);

/** Flags that make a read command run a program or write a file. */
const FORBIDDEN_FLAGS = [
  /^--output(=|$)/,
  /^--textconv$/,
  /^--filters$/,
  /^--ext-diff$/,
  /^-O/,
  /^--open-files-in-pager(=|$)/,
];

/** Applied to every call. Command-line configuration outranks the repository's own. */
const HARDENING = [
  "--no-pager",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.pager=cat",
  "-c",
  "log.showSignature=false",
  // No transport of any kind: a partial clone must not fetch a missing object.
  "-c",
  "protocol.allow=never",
];

/** Added after the subcommand, so no caller can forget them. */
const SUBCOMMAND_FLAGS: Record<string, string[]> = {
  diff: ["--no-ext-diff", "--no-textconv"],
  grep: ["--no-textconv"],
};

function assertAllowed(args: readonly string[]): string {
  const subcommand = args[0];
  if (subcommand === undefined || !READ_ONLY_SUBCOMMANDS.has(subcommand)) {
    throw new Error(`git subcommand not allowed: ${String(subcommand)}`);
  }
  for (let index = 1; index < args.length; index++) {
    const arg = args[index] ?? "";
    // Everything after these markers is a path, a revision or a pattern, not a flag.
    if (arg === "--" || arg === "--end-of-options") break;
    if (arg === "-e") {
      index++;
      continue;
    }
    if (FORBIDDEN_FLAGS.some((flag) => flag.test(arg))) {
      throw new Error(`git flag not allowed: ${arg}`);
    }
  }
  return subcommand;
}

function environment(repoPath: string): NodeJS.ProcessEnv {
  // Built from scratch: nothing from the caller's environment, such as
  // GIT_EXTERNAL_DIFF or GIT_CONFIG_COUNT, reaches git.
  return {
    PATH: process.env.PATH,
    HOME: "/nonexistent",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    // A path is a path. Without this, a file named "a*.txt" or ":(top)x" is
    // read as a pattern and matches files it should not.
    GIT_LITERAL_PATHSPECS: "1",
    // The given path must itself be the repository. Without this, git walks up
    // and may read a different repository than the one that was asked for.
    GIT_CEILING_DIRECTORIES: dirname(repoPath),
    LC_ALL: "C",
  };
}

/**
 * Runs one read-only git command in `repoPath`.
 *
 * A non-zero exit, a timeout or too much output is an expected outcome and
 * comes back as `{ ok: false }`. A disallowed subcommand or flag is a bug in
 * the caller and throws.
 */
export async function git(
  repoPath: string,
  args: readonly string[],
  options: GitOptions = {},
): Promise<GitResult> {
  const subcommand = assertAllowed(args);
  const root = resolve(repoPath);
  const argv = [
    ...HARDENING,
    subcommand,
    ...(SUBCOMMAND_FLAGS[subcommand] ?? []),
    ...args.slice(1),
  ];

  return new Promise((done) => {
    execFile(
      "git",
      argv,
      {
        cwd: root,
        env: environment(root),
        encoding: "buffer",
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
      },
      (error, stdout, stderr) => {
        if (!error) {
          done({ ok: true, stdout });
          return;
        }
        const failure = { ok: false as const, stderr: stderr.toString("utf8") };
        if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          done({ ...failure, reason: "output-limit", exitCode: null });
        } else if (error.killed) {
          done({ ...failure, reason: "timeout", exitCode: null });
        } else if (typeof error.code === "number") {
          done({ ...failure, reason: "exit", exitCode: error.code });
        } else {
          done({ ...failure, reason: "spawn", exitCode: null, stderr: error.message });
        }
      },
    );
  });
}
