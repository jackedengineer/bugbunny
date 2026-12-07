import { createHash } from "node:crypto";

/**
 * An identity for a problem that survives a later push.
 *
 * Built from what kind of problem it is, which file it is in and the cited
 * code with whitespace squeezed out. Line numbers are left out on purpose: an
 * unrelated edit higher up the file moves every line below it, and the same
 * problem must still be recognised so it is not reported twice or un-suppressed.
 */
export function fingerprint(
  key: { category: string; path: string; line: number },
  citedText: string,
): string {
  const text = citedText.replace(/\s+/g, " ").trim();
  // With no text to compare (the file was cut before the cited line), the line
  // number is the only thing left that tells two problems in one file apart.
  const anchor = text === "" ? `line:${key.line}` : text;
  return createHash("sha256")
    .update(`${key.category}\n${key.path}\n${anchor}`)
    .digest("hex")
    .slice(0, 16);
}
