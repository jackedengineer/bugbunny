import type { Candidate, Location } from "@bugbunny/shared";
import { describe, expect, it } from "vitest";
import type { ChangedFile, ChangeSet, Hunk } from "../diff/change-set.ts";
import { checkPreExisting } from "./pre-existing.ts";
import type { GateItem } from "./types.ts";

/** A hunk that touches head-side lines `start` to `end`, or a pure removal after `start`. */
function hunk(start: number, end?: number): Hunk {
  const headLines = end === undefined ? 0 : end - start + 1;
  return { baseStart: start, baseLines: 1, headStart: start, headLines, added: [] };
}

function file(path: string, hunks: Hunk[], extra: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path,
    status: "modified",
    kind: "file",
    binary: false,
    modeChanged: false,
    addedLines: 1,
    removedLines: 1,
    riskTags: [],
    hunks,
    ...extra,
  };
}

function changeSet(...files: ChangedFile[]): ChangeSet {
  return { fromSha: "a".repeat(40), headSha: "b".repeat(40), files };
}

function item(id: string, location: Location, causedBy?: Location): GateItem {
  const candidate: Candidate = {
    id,
    origin: "finder",
    source: "finder:correctness",
    category: "correctness/broken-caller",
    severity: "high",
    confidence: 0.9,
    title: "Caller passes the old argument order",
    explanation: "The signature changed but this call was not updated.",
    location,
    evidence: [],
    ...(causedBy === undefined ? {} : { causedBy }),
  };
  return { candidate, citedText: "" };
}

const on = { enabled: true };

// The change touches lines 10 to 12 of src/a.ts.
const change = changeSet(file("src/a.ts", [hunk(10, 12)]));

describe("checkPreExisting", () => {
  it("keeps a candidate on a line the change touched", () => {
    const { kept, dropped } = checkPreExisting(
      [item("c_1", { path: "src/a.ts", line: 11 })],
      change,
      on,
    );

    expect(kept.map((i) => i.candidate.id)).toEqual(["c_1"]);
    expect(dropped).toEqual([]);
  });

  it.each([
    [7, true],
    [6, false],
    [15, true],
    [16, false],
  ])("treats line %i, beside a change on lines 10 to 12, as touched: %s", (line, expected) => {
    const { kept } = checkPreExisting([item("c_1", { path: "src/a.ts", line })], change, on);

    expect(kept.length === 1).toBe(expected);
  });

  it("keeps a candidate whose range reaches to within three lines of the change", () => {
    const { kept } = checkPreExisting(
      [item("c_1", { path: "src/a.ts", line: 1, endLine: 7 })],
      change,
      on,
    );

    expect(kept).toHaveLength(1);
  });

  it("holds back a candidate far from the change, and says so", () => {
    const { kept, dropped } = checkPreExisting(
      [item("c_1", { path: "src/a.ts", line: 80 })],
      change,
      on,
    );

    expect(kept).toEqual([]);
    expect(dropped).toEqual([
      {
        candidateId: "c_1",
        step: "pre-existing",
        action: "dropped",
        reason:
          "cites src/a.ts:80, more than 3 lines from anything this change touched, and names no changed line as its cause",
      },
    ]);
  });

  it("holds back a candidate in a file the change does not include", () => {
    const { kept, dropped } = checkPreExisting(
      [item("c_1", { path: "src/old.ts", line: 5 })],
      change,
      on,
    );

    expect(kept).toEqual([]);
    expect(dropped[0]?.reason).toBe(
      "cites src/old.ts:5, a file this change does not touch, and names no changed line as its cause",
    );
  });

  it("keeps a candidate on untouched code that names a touched line as its cause", () => {
    const caller = item("c_1", { path: "src/caller.ts", line: 40 }, { path: "src/a.ts", line: 11 });

    const { kept, dropped } = checkPreExisting([caller], change, on);

    expect(dropped).toEqual([]);
    expect(kept[0]?.candidate.causedBy).toEqual({ path: "src/a.ts", line: 11 });
  });

  it.each([
    ["an untouched line of a changed file", { path: "src/a.ts", line: 200 }],
    ["a file the change does not include", { path: "src/elsewhere.ts", line: 3 }],
  ])("is not rescued by a stated cause on %s", (_label, cause) => {
    const { kept, dropped } = checkPreExisting(
      [item("c_1", { path: "src/caller.ts", line: 40 }, cause)],
      change,
      on,
    );

    expect(kept).toEqual([]);
    expect(dropped[0]?.reason).toContain(
      `its stated cause, ${cause.path}:${cause.line}, is not a line this change touched`,
    );
  });

  it("counts the lines beside a pure removal as touched", () => {
    // Something was deleted after line 20, so nothing on the head side was added there.
    const removal = changeSet(file("src/auth.ts", [hunk(20)]));

    const { kept, dropped } = checkPreExisting(
      [
        item("c_1", { path: "src/auth.ts", line: 21 }),
        item("c_2", { path: "src/auth.ts", line: 60 }),
      ],
      removal,
      on,
    );

    expect(kept.map((i) => i.candidate.id)).toEqual(["c_1"]);
    expect(dropped.map((d) => d.candidateId)).toEqual(["c_2"]);
  });

  it("keeps a candidate in a changed file whose hunks could not be loaded", () => {
    const unknown = changeSet(file("src/a.ts", [], { hunksUnavailable: "timeout" }));

    const { kept } = checkPreExisting([item("c_1", { path: "src/a.ts", line: 500 })], unknown, on);

    expect(kept).toHaveLength(1);
  });

  it("keeps everything when the check is switched off", () => {
    const { kept, dropped } = checkPreExisting(
      [item("c_1", { path: "src/old.ts", line: 5 })],
      change,
      { enabled: false },
    );

    expect(kept).toHaveLength(1);
    expect(dropped).toEqual([]);
  });
});
