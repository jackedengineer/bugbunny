import type { ChangeSet } from "../diff/change-set.ts";
import { HIGH_RISK_TAGS, isProse } from "../diff/risk.ts";
import type { Depth, TriageStage } from "../stages.ts";

const PATHS_NAMED = 3;

/**
 * Decides how hard to look at a change from its file paths alone.
 *
 * This runs before anything expensive, so a pull request that only edits
 * documentation costs nothing, and one that touches sign-in or payments gets
 * the deeper review without a model having to notice.
 */
export function triageByRules(changeSet: ChangeSet): { depth: Depth; reason: string } {
  if (changeSet.files.length === 0) return { depth: "skip", reason: "nothing changed" };

  const toReview = changeSet.files.filter(
    (file) => !file.exclusion && !file.notReviewed && !isProse(file.path),
  );
  if (toReview.length === 0) {
    return { depth: "skip", reason: "only documentation or excluded files changed" };
  }

  const risky = toReview.filter((file) => file.riskTags.some((tag) => HIGH_RISK_TAGS.has(tag)));
  if (risky.length === 0) {
    const count = `${toReview.length} ${toReview.length === 1 ? "file" : "files"}`;
    return { depth: "standard", reason: `${count} to review, none on a high-risk path` };
  }

  const tags = [
    ...new Set(risky.flatMap((file) => file.riskTags.filter((tag) => HIGH_RISK_TAGS.has(tag)))),
  ].sort();
  const paths = risky.map((file) => file.path).sort();
  const more = paths.length > PATHS_NAMED ? ` and ${paths.length - PATHS_NAMED} more` : "";
  return {
    depth: "deep",
    reason: `touches ${tags.join(", ")}: ${paths.slice(0, PATHS_NAMED).join(", ")}${more}`,
  };
}

/** The default triage stage. `review-agents` may replace it with one that asks a model. */
export const ruleBasedTriage: TriageStage = {
  decide: async (ctx) => triageByRules(ctx.changeSet),
};
