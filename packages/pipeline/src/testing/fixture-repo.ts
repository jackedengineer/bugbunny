import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** A string or bytes writes a file; `null` deletes it. */
export type FixtureFile = string | Uint8Array | { symlink: string } | { executable: string } | null;

export interface FixtureCommit {
  message?: string;
  /** Switch to this branch first, creating it from the current commit if needed. */
  branch?: string;
  files?: Record<string, FixtureFile>;
  /** Old path to new path, moved with `git mv`. */
  rename?: Record<string, string>;
}

export interface FixtureRepo {
  path: string;
  /** One commit id per described commit, in order. */
  shas: string[];
  git(args: string[]): Promise<string>;
  cleanup(): Promise<void>;
}

// 2026-01-01T00:00:00Z. Fixed dates and identity make commit ids repeatable.
const EPOCH = 1_767_225_600;

/**
 * Builds a real git repository in a temporary directory.
 *
 * Tests use this instead of mocking git: the bugs worth catching are in how
 * git actually behaves with renames, modes, symlinks and odd paths.
 */
export async function createFixtureRepo(commits: FixtureCommit[]): Promise<FixtureRepo> {
  const path = await mkdtemp(join(tmpdir(), "bugbunny-fixture-"));

  // Built from scratch rather than inherited, so nothing in the developer's or
  // the CI machine's git configuration can change what the fixture looks like.
  const baseEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: path,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Fixture Author",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture Author",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    LC_ALL: "C",
    TZ: "UTC",
  };

  async function git(args: string[], date?: string): Promise<string> {
    const env = date ? { ...baseEnv, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : baseEnv;
    const { stdout } = await run("git", args, { cwd: path, env, maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  }

  async function switchBranch(branch: string, hasCommits: boolean): Promise<void> {
    if (!hasCommits) {
      // No commit exists yet, so there is nothing to branch from: rename the unborn branch.
      await git(["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
      return;
    }
    const exists = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
      () => true,
      () => false,
    );
    await git(exists ? ["checkout", "--quiet", branch] : ["checkout", "--quiet", "-b", branch]);
  }

  async function writeEntry(relative: string, file: FixtureFile): Promise<void> {
    const target = join(path, relative);
    await rm(target, { force: true });
    if (file === null) return;
    await mkdir(dirname(target), { recursive: true });
    if (typeof file === "string" || file instanceof Uint8Array) {
      await writeFile(target, file);
    } else if ("symlink" in file) {
      await symlink(file.symlink, target);
    } else {
      await writeFile(target, file.executable);
      await chmod(target, 0o755);
    }
  }

  await git(["init", "--quiet", "--initial-branch=main"]);

  const shas: string[] = [];
  for (const [index, commit] of commits.entries()) {
    if (commit.branch) await switchBranch(commit.branch, shas.length > 0);
    for (const [from, to] of Object.entries(commit.rename ?? {})) {
      await mkdir(dirname(join(path, to)), { recursive: true });
      await git(["mv", from, to]);
    }
    for (const [relative, file] of Object.entries(commit.files ?? {})) {
      await writeEntry(relative, file);
    }
    await git(["add", "--all"]);
    const date = `${EPOCH + index * 60} +0000`;
    await git(
      ["commit", "--quiet", "--allow-empty", "-m", commit.message ?? `commit ${index}`],
      date,
    );
    shas.push((await git(["rev-parse", "HEAD"])).trim());
  }

  return {
    path,
    shas,
    git: (args) => git(args),
    cleanup: () => rm(path, { recursive: true, force: true }),
  };
}
