import { hasControlCharacter } from "./path.ts";

export type CompiledGlob =
  | { ok: true; test(path: string): boolean }
  | { ok: false; message: string };

const MAX_PATTERN_LENGTH = 256;
const REGEX_SPECIAL = /[.+^$()|[\]\\]/;

/**
 * Compiles a glob into a matcher for repository paths.
 *
 * Supported: `*` within a directory, `?` for one character, `**` across
 * directories, and `{a,b}` alternatives. Everything else is plain text.
 *
 * Node's built-in matcher is not used because it skips directories whose name
 * starts with a dot, and a code search has to see `.github` and its like.
 */
export function compileGlob(pattern: string): CompiledGlob {
  if (pattern === "") return { ok: false, message: "pattern is empty" };
  if (pattern.length > MAX_PATTERN_LENGTH) return { ok: false, message: "pattern is too long" };
  if (hasControlCharacter(pattern)) {
    return { ok: false, message: "pattern contains a control character" };
  }

  let source = "";
  let inBraces = false;
  let index = 0;
  while (index < pattern.length) {
    const char = pattern.charAt(index);
    if (char === "*" && pattern.charAt(index + 1) === "*") {
      while (pattern.charAt(index) === "*") index++;
      if (pattern.charAt(index) === "/") {
        index++;
        // Repeated "**/" means the same as one. Collapsing them keeps the
        // expression linear: stacked optional groups backtrack explosively.
        while (pattern.startsWith("**/", index)) index += 3;
        source += "(?:[^/]+/)*";
      } else {
        source += ".*";
      }
      continue;
    }
    if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else if (char === "{" && !inBraces) {
      inBraces = true;
      source += "(?:";
    } else if (char === "}" && inBraces) {
      inBraces = false;
      source += ")";
    } else if (char === "," && inBraces) source += "|";
    else source += REGEX_SPECIAL.test(char) || char === "{" || char === "}" ? `\\${char}` : char;
    index++;
  }
  if (inBraces) return { ok: false, message: "pattern has an unclosed brace" };

  const expression = new RegExp(`^${source}$`);
  return { ok: true, test: (path) => expression.test(path) };
}
