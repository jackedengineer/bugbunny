import { readFile } from "node:fs/promises";
import type { Finding } from "@bugbunny/shared";
import { z } from "zod";
import type { GateDecision, StepResult } from "./types.ts";

/**
 * What a team has dismissed. A category entry is either a whole category
 * ("style/naming") or a whole area ("style/*").
 */
export const SuppressionFile = z.object({
  version: z.literal(1),
  fingerprints: z.array(z.string().min(1)).default([]),
  categories: z.array(z.string().min(1)).default([]),
});

export interface SuppressionStore {
  /** Why this finding is suppressed, or null when it is not. */
  reasonFor(finding: Finding): string | null;
}

export const NO_SUPPRESSIONS: SuppressionStore = { reasonFor: () => null };

function areaOf(category: string): string {
  return category.split("/")[0] ?? category;
}

export function createSuppressionStore(data: {
  fingerprints: readonly string[];
  categories: readonly string[];
}): SuppressionStore {
  const fingerprints = new Set(data.fingerprints);
  const categories = new Set(data.categories);
  return {
    reasonFor(finding) {
      if (fingerprints.has(finding.fingerprint)) {
        return `this exact finding was dismissed before (fingerprint ${finding.fingerprint})`;
      }
      if (categories.has(finding.category)) {
        return `the category ${finding.category} is dismissed for this repository`;
      }
      const area = `${areaOf(finding.category)}/*`;
      if (categories.has(area)) return `the area ${area} is dismissed for this repository`;
      return null;
    },
  };
}

export type LoadedStore = { ok: true; store: SuppressionStore } | { ok: false; message: string };

/**
 * Loads suppressions from a JSON file. A file that does not exist yet means
 * nothing has been dismissed. A file that exists but cannot be understood is
 * an error: silently ignoring it would bring back every dismissed finding.
 */
export async function loadSuppressionStore(path: string): Promise<LoadedStore> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: true, store: NO_SUPPRESSIONS };
    }
    return { ok: false, message: `could not read the suppression file: ${String(error)}` };
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, message: "the suppression file is not valid JSON" };
  }
  const parsed = SuppressionFile.safeParse(json);
  if (!parsed.success) {
    return { ok: false, message: "the suppression file does not have the expected shape" };
  }
  return { ok: true, store: createSuppressionStore(parsed.data) };
}

/**
 * Drops findings the team has already dismissed. Findings in a critical area
 * are never dropped here, whatever the store says: a leaked secret that was
 * waved through once must still be reported the next time.
 */
export function applySuppression(
  findings: readonly Finding[],
  store: SuppressionStore,
  criticalAreas: readonly string[],
): StepResult<Finding> {
  const kept: Finding[] = [];
  const dropped: GateDecision[] = [];

  for (const finding of findings) {
    const reason = criticalAreas.includes(areaOf(finding.category))
      ? null
      : store.reasonFor(finding);
    if (reason === null) {
      kept.push(finding);
    } else {
      dropped.push({ candidateId: finding.id, step: "suppression", action: "dropped", reason });
    }
  }

  return { kept, dropped };
}
