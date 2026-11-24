import { git } from "./exec.ts";

export type ResolveResult =
  | { ok: true; sha: string }
  | { ok: false; reason: "invalid" | "not-found" | "git-failed"; message: string };

const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

// Branch names, tags, commit ids and relative forms such as HEAD~2 or v1^{commit}.
// The first character cannot be a dash, so a ref can never be read as an option.
const SAFE_REF = /^[A-Za-z0-9_][A-Za-z0-9._/@^~{}+-]*$/;
const MAX_REF_LENGTH = 255;

function validateRef(ref: string): string | null {
  if (ref.length === 0) return "ref is empty";
  if (ref.length > MAX_REF_LENGTH) return "ref is too long";
  if (ref.startsWith("-")) return "ref begins with a dash";
  if (ref.includes("..")) return "ref is a range, not a single commit";
  if (!SAFE_REF.test(ref)) return "ref contains characters that are not allowed";
  return null;
}

/**
 * Turns a ref supplied by a caller into a full commit id.
 *
 * The ref is validated before git is run at all. Everything after this point
 * in the pipeline works with the returned id, never with the original string.
 */
export async function resolveCommit(repoPath: string, ref: string): Promise<ResolveResult> {
  const problem = validateRef(ref);
  if (problem) return { ok: false, reason: "invalid", message: problem };

  const result = await git(repoPath, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  if (!result.ok) {
    return result.reason === "exit"
      ? { ok: false, reason: "not-found", message: `no commit found for ${ref}` }
      : { ok: false, reason: "git-failed", message: result.stderr || result.reason };
  }

  const sha = result.stdout.toString("utf8").trim();
  return FULL_SHA.test(sha)
    ? { ok: true, sha }
    : {
        ok: false,
        reason: "git-failed",
        message: "git returned something that is not a commit id",
      };
}

/** The best common ancestor of two commits: where a change started from. */
export async function mergeBase(repoPath: string, a: string, b: string): Promise<ResolveResult> {
  if (!FULL_SHA.test(a) || !FULL_SHA.test(b)) {
    throw new Error("mergeBase needs a full commit id for both commits");
  }

  const result = await git(repoPath, ["merge-base", a, b]);
  if (!result.ok) {
    return result.reason === "exit"
      ? { ok: false, reason: "not-found", message: "the two commits share no history" }
      : { ok: false, reason: "git-failed", message: result.stderr || result.reason };
  }
  return { ok: true, sha: result.stdout.toString("utf8").trim() };
}
