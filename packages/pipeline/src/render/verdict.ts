import {
  type Evidence,
  type Finding,
  formatResultLine,
  GATE_STEPS,
  type GateStep,
  type Location,
  type RunStatus,
  type Severity,
  type Verification,
} from "@bugbunny/shared";
import { allowedAddress, codeSpan, sanitiseBlock, sanitiseInline } from "./sanitise.ts";

/**
 * Renders the one comment a developer reads.
 *
 * Two rules shape it. Every word that came from a model or a repository goes
 * through the sanitiser, and the only raw HTML is what is written here. And a
 * run that did not finish can never read as a clean result: the first line
 * says "Review incomplete" before anything else.
 */

export interface VerdictInput {
  status: RunStatus;
  findings: readonly Finding[];
  heldBack: { count: number; byStep: Record<GateStep, number> };
  /** Why the run is not complete; for a skipped run, why there was nothing to do. */
  reasons: readonly string[];
  /** The commit reviewed. Null when the run failed before it was known. */
  head: string | null;
  filesReviewed: number;
  filesNotReviewed: readonly string[];
}

export interface VerdictOptions {
  /** Hosts that evidence and explanations may link to. None by default. */
  allowedLinkHosts?: readonly string[];
}

/** GitHub accepts comments of up to 65,536 characters. This leaves room, and keeps a verdict readable. */
export const MAX_VERDICT_CHARS = 20_000;

const LIMITS = {
  title: 160,
  explanation: 1_500,
  evidenceSummary: 300,
  evidenceItems: 5,
  reason: 200,
  reasons: 5,
  filesNamed: 20,
  path: 160,
};

const SEVERITIES: readonly Severity[] = ["blocker", "high", "medium", "low"];
const SEVERITY_LABEL: Record<Severity, string> = {
  blocker: "Blocker",
  high: "High",
  medium: "Medium",
  low: "Low",
};

const VERIFIED_BY: Record<Exclude<Verification, "unverified">, string> = {
  "deterministic-check": "a deterministic check",
  "code-reading": "reading the code",
  "failing-test": "a failing test",
  "runtime-probe": "running the app",
};

const EVIDENCE_LABEL: Record<Evidence["kind"], string> = {
  "code-path": "Code path",
  test: "Test",
  trace: "Trace",
  video: "Video",
  screenshot: "Screenshot",
  log: "Log",
};

const HELD_BACK: Record<GateStep, string> = {
  validation: "not in the expected form",
  location: "citing code that is not there",
  "pre-existing": "on code this change did not touch",
  verification: "not confirmed by the verifier",
  merge: "merged into another finding",
  threshold: "below the confidence floor",
  suppression: "dismissed before",
  cap: "beyond the number shown",
};

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function bySeverity(findings: readonly Finding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { blocker: 0, high: 0, medium: 0, low: 0 };
  for (const finding of findings) counts[finding.severity]++;
  return counts;
}

/** A file and line as code. A long path keeps its end, where the file name is. */
function at(location: Location): string {
  const path =
    location.path.length > LIMITS.path
      ? `…${location.path.slice(-(LIMITS.path - 1))}`
      : location.path;
  const lines =
    location.endLine !== undefined && location.endLine !== location.line
      ? `${location.line}-${location.endLine}`
      : `${location.line}`;
  return codeSpan(`${path}:${lines}`, LIMITS.path + 30);
}

function heading(finding: Finding, number: number, options: VerdictOptions): string {
  const title = sanitiseInline(finding.title, { maxChars: LIMITS.title, ...options });
  const confidence = Math.round(finding.confidence * 100);
  return [
    `### ${number}. ${SEVERITY_LABEL[finding.severity]}: ${title}`,
    `${at(finding.location)} · ${codeSpan(finding.category)} · confidence ${confidence}%`,
  ].join("\n\n");
}

function evidenceLine(evidence: Evidence, options: VerdictOptions): string {
  const summary = sanitiseInline(evidence.summary, {
    maxChars: LIMITS.evidenceSummary,
    ...options,
  });
  let link = "";
  if (evidence.url !== undefined) {
    const allowed = allowedAddress(evidence.url, options.allowedLinkHosts ?? []);
    link = allowed === null ? ` (${codeSpan(evidence.url)})` : ` ([open](${allowed}))`;
  }
  return `- ${EVIDENCE_LABEL[evidence.kind]}: ${summary}${link}`;
}

/** The problem first, then where it comes from, then a collapsed note on how it was checked. */
function detail(finding: Finding, options: VerdictOptions): string {
  const parts = [sanitiseBlock(finding.explanation, { maxChars: LIMITS.explanation, ...options })];
  if (finding.causedBy) parts.push(`Caused by the change at ${at(finding.causedBy)}.`);

  const reportedBy = `Reported by ${finding.sources.map((source) => codeSpan(source, 80)).join(", ")}.`;
  if (finding.verifiedBy === "unverified") {
    parts.push(`Not verified. ${reportedBy}`);
    return parts.join("\n\n");
  }

  const shown = finding.evidence.slice(0, LIMITS.evidenceItems);
  const evidence = shown.map((item) => evidenceLine(item, options));
  const more = finding.evidence.length - shown.length;
  if (more > 0) evidence.push(`- and ${more} more`);
  // The blank lines matter: without them GitHub shows what is inside as raw text.
  parts.push(
    [
      "<details>",
      `<summary>How it was verified: ${VERIFIED_BY[finding.verifiedBy]}</summary>`,
      "",
      ...(evidence.length > 0 ? [evidence.join("\n"), ""] : []),
      reportedBy,
      "",
      "</details>",
    ].join("\n"),
  );
  return parts.join("\n\n");
}

function summary(input: VerdictInput, options: VerdictOptions): string[] {
  const { status, findings } = input;
  const files = count(input.filesReviewed, "file");
  const commit = input.head === null ? "" : ` at ${codeSpan(input.head.slice(0, 7))}`;
  const counts = bySeverity(findings);
  const breakdown = SEVERITIES.filter((severity) => counts[severity] > 0)
    .map((severity) => `${counts[severity]} ${severity}`)
    .join(", ");
  const safe = (reason: string) => sanitiseInline(reason, { maxChars: LIMITS.reason, ...options });

  if (status === "skipped") {
    return [`**Nothing to review:** ${safe(input.reasons.join("; ") || "no reason given")}.`];
  }
  if (status === "complete") {
    return findings.length === 0
      ? [`**All clear.** Reviewed ${files}${commit} and found nothing to report.`]
      : [`**${count(findings.length, "finding")}** in ${files}${commit}: ${breakdown}.`];
  }

  // Partial or failed. This must be the first thing read, whatever follows.
  const lines = [
    status === "failed"
      ? "**Review incomplete.** The review could not run."
      : "**Review incomplete.** Part of this review did not run, so it does not cover the whole change.",
  ];
  const shown = input.reasons.slice(0, LIMITS.reasons).map((reason) => `- ${safe(reason)}`);
  const more = input.reasons.length - shown.length;
  if (more > 0) shown.push(`- and ${more} more`);
  if (shown.length > 0) lines.push(shown.join("\n"));
  if (input.filesNotReviewed.length > 0) {
    const named = input.filesNotReviewed
      .slice(0, LIMITS.filesNamed)
      .map((path) => codeSpan(path, LIMITS.path));
    const rest = input.filesNotReviewed.length - named.length;
    lines.push(`Not reviewed: ${named.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`);
  }
  if (findings.length > 0) {
    lines.push(
      `**${count(findings.length, "finding")}** in what was reviewed (${files}${commit}): ${breakdown}.`,
    );
  }
  return lines;
}

function heldBackLine(heldBack: VerdictInput["heldBack"]): string | null {
  if (heldBack.count === 0) return null;
  const parts = GATE_STEPS.filter((step) => heldBack.byStep[step] > 0).map(
    (step) => `${heldBack.byStep[step]} ${HELD_BACK[step]}`,
  );
  const opening =
    heldBack.count === 1
      ? "1 candidate was held back and is not shown"
      : `${heldBack.count} candidates were held back and are not shown`;
  return `${opening}: ${parts.join(", ")}.`;
}

const SEPARATOR = "\n\n";

export function renderVerdict(input: VerdictInput, options: VerdictOptions = {}): string {
  const resultLine = formatResultLine({
    v: 1,
    status: input.status,
    findings: bySeverity(input.findings),
    heldBack: input.heldBack.count,
    head: input.head,
  });
  const held = heldBackLine(input.heldBack);
  const tail = [...(held ? [held] : []), resultLine];

  // What the tail and the notes about anything left out will need.
  const reserved = tail.join(SEPARATOR).length + SEPARATOR.length + 400;
  let room = MAX_VERDICT_CHARS - reserved;
  const body: string[] = [];
  const add = (part: string): boolean => {
    if (part.length + SEPARATOR.length > room) return false;
    body.push(part);
    room -= part.length + SEPARATOR.length;
    return true;
  };

  const [headline = "", ...rest] = summary(input, options);
  add(headline);
  for (const part of rest) add(part);

  // Findings arrive most severe first. Each is shown in full while there is
  // room, then by its heading alone, then only counted: a verdict is never
  // cut in the middle of a finding.
  let withoutDetail = 0;
  let notShown = 0;
  input.findings.forEach((finding, index) => {
    const top = heading(finding, index + 1, options);
    if (notShown > 0) notShown++;
    else if (add(`${top}${SEPARATOR}${detail(finding, options)}`)) return;
    else if (add(`${top}${SEPARATOR}Detail left out to keep this comment short.`)) withoutDetail++;
    else notShown++;
  });
  if (withoutDetail > 0 || notShown > 0) {
    const missing =
      notShown > 0
        ? `${count(notShown, "more finding is", "more findings are")} not shown here to keep this comment short. `
        : "";
    body.push(`${missing}Everything is in \`findings.json\`.`);
  }

  const verdict = `${[...body, ...tail].join(SEPARATOR)}\n`;
  if (verdict.length < MAX_VERDICT_CHARS) return verdict;
  // Not reachable while the reserve above holds. If it ever is, say less
  // rather than post something cut off: the headline and the result line.
  return `${[headline.slice(0, 2_000), ...tail].join(SEPARATOR)}\n`;
}
