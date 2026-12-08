import type { UsageRecord } from "@bugbunny/shared";
import { type NanoUsd, nanoToUsd, nanoUsd, promptTokens } from "./prices.ts";
import type { TokenUsage } from "./types.ts";

/** One call's worth of spending, as the client records it. */
export interface LedgerEntry {
  stage: string;
  tier: string;
  model: string;
  usage: TokenUsage;
  cost: NanoUsd;
}

export interface Ledger {
  record(entry: LedgerEntry): void;
  /** One record per stage, tier and model, in the order each first appeared. */
  records(): UsageRecord[];
}

interface Total {
  record: UsageRecord;
  /** Kept in nano-dollars while adding up, so the sum is exact. */
  cost: number;
}

/**
 * Keeps what a run spent, in the shape the pipeline's report sums: who asked,
 * on which tier, which model answered.
 */
export function createLedger(): Ledger {
  const totals = new Map<string, Total>();

  return {
    record({ stage, tier, model, usage, cost }) {
      const key = JSON.stringify([stage, tier, model]);
      let total = totals.get(key);
      if (!total) {
        total = {
          cost: 0,
          record: {
            stage,
            tier,
            model,
            calls: 0,
            inputTokens: 0,
            cachedInputTokens: 0,
            cacheWriteInputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
          },
        };
        totals.set(key, total);
      }
      total.record.calls += 1;
      // Input is everything that was sent; the two cache figures are parts of it.
      total.record.inputTokens += promptTokens(usage);
      total.record.cachedInputTokens += usage.cacheReadInputTokens;
      total.record.cacheWriteInputTokens += usage.cacheWriteInputTokens;
      total.record.outputTokens += usage.outputTokens;
      total.cost += cost;
    },
    records: () =>
      [...totals.values()].map(({ record, cost }) => ({
        ...record,
        costUsd: nanoToUsd(nanoUsd(cost)),
      })),
  };
}
