import type { UsageRecord } from "@bugbunny/shared";

const COUNTED = [
  "calls",
  "inputTokens",
  "cachedInputTokens",
  "cacheWriteInputTokens",
  "outputTokens",
] as const;

/** Money is added up in whole billionths of a dollar, so the total has no floating-point dust. */
const UNITS = 1_000_000_000;

/**
 * Adds up what the stages spent: one line per stage, tier and model, in the
 * order each first appeared. The pipeline only sums; what a call costs is
 * worked out by whoever made it.
 */
export function sumUsage(records: readonly UsageRecord[]): UsageRecord[] {
  const totals = new Map<string, UsageRecord & { units: number }>();
  for (const record of records) {
    const key = JSON.stringify([record.stage, record.tier, record.model]);
    const total = totals.get(key);
    if (!total) {
      totals.set(key, { ...record, units: Math.round(record.costUsd * UNITS) });
      continue;
    }
    for (const field of COUNTED) total[field] += record[field];
    total.units += Math.round(record.costUsd * UNITS);
  }
  return [...totals.values()].map(({ units, ...record }) => ({
    ...record,
    costUsd: units / UNITS,
  }));
}
