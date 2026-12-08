import type { Check } from "../stages.ts";
import { isPlaceholder, SECRET_PATTERNS } from "./patterns.ts";

export interface SecretMatch {
  kind: string;
  name: string;
  /** Safe to show: a short prefix and a mask, never the value. */
  masked: string;
}

const MASK = "********";
const MAX_PREFIX_CHARS = 6;

/**
 * Shows enough of a key for its owner to recognise which one it is, and no
 * more: at most six characters, and never more than a quarter of the value.
 */
export function maskSecret(value: string): string {
  const shown = Math.min(MAX_PREFIX_CHARS, Math.floor(value.length / 4));
  return `${value.slice(0, shown)}${MASK}`;
}

/**
 * Finds key-shaped strings in one line of text. The value itself never leaves
 * this function: what comes back is the kind and a masked form.
 */
export function findSecrets(text: string): SecretMatch[] {
  const found = new Map<string, SecretMatch>();
  for (const pattern of SECRET_PATTERNS) {
    for (const [value] of text.matchAll(pattern.regex)) {
      if (pattern.matchIsSecret && isPlaceholder(value)) continue;
      // The same kind twice on one line is one thing to fix.
      if (found.has(pattern.kind)) continue;
      found.set(pattern.kind, {
        kind: pattern.kind,
        name: pattern.name,
        masked: pattern.matchIsSecret ? maskSecret(value) : value,
      });
    }
  }
  return [...found.values()];
}

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Reports keys and private keys on the lines a change adds.
 *
 * Only added lines are read: a key that was already there is not this
 * change's doing, and one being removed is someone cleaning up. It is
 * deterministic, so its findings need no verifier, and it is the one check
 * cheap enough to run on every review.
 */
export const secretScan: Check = {
  name: "secret-scan",
  run: async (ctx) => {
    const candidates: unknown[] = [];
    for (const file of ctx.changeSet.files) {
      if (ctx.signal.aborted) break;
      for (const hunk of file.hunks) {
        for (const added of hunk.added) {
          for (const match of findSecrets(added.text)) {
            candidates.push({
              category: `secret/${match.kind}`,
              severity: "blocker",
              confidence: 1,
              title: `${capitalised(match.name.replace(/^an? /, ""))} committed to the repository`,
              explanation:
                `This line adds what looks like ${match.name} (\`${match.masked}\`). ` +
                "Once pushed it stays in the repository's history, so deleting the line is not " +
                "enough: revoke the key, issue a new one, and load it from the environment or a " +
                "secret store instead.",
              location: { path: file.path, line: added.line },
              evidence: [
                {
                  kind: "code-path",
                  summary: `Matches the format of ${match.name}: \`${match.masked}\``,
                },
              ],
            });
          }
        }
      }
    }
    return { candidates };
  },
};
