export type PathResult = { ok: true; path: string } | { ok: false; message: string };

const MAX_PATH_LENGTH = 4096;

export function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Checks a path supplied by a stage and returns it in one canonical form:
 * relative to the repository root, no empty or "." segments, no trailing slash.
 *
 * Files are read from git objects, so a path can never reach the disk outside
 * the repository. This check still refuses anything that looks like an escape
 * or an option, so a bad path fails loudly here and not somewhere less obvious.
 */
export function validatePath(input: string, options: { allowRoot?: boolean } = {}): PathResult {
  if (input.length > MAX_PATH_LENGTH) return { ok: false, message: "path is too long" };
  if (hasControlCharacter(input)) {
    return { ok: false, message: "path contains a control character" };
  }
  if (input.startsWith("/")) return { ok: false, message: "path is absolute" };

  const segments = input.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) {
    return { ok: false, message: "path refers to a parent directory" };
  }

  const path = segments.join("/");
  if (path.startsWith("-")) return { ok: false, message: "path begins with a dash" };
  if (path === "" && !options.allowRoot) return { ok: false, message: "path is empty" };
  return { ok: true, path };
}
