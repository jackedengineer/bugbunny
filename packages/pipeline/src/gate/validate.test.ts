import { describe, expect, it } from "vitest";
import { validateCandidates } from "./validate.ts";

const raw = {
  category: "authz/missing-ownership-check",
  severity: "high",
  confidence: 0.9,
  title: "Any signed-in user can read another user's invoices",
  explanation: "The handler never compares the invoice owner to the session user.",
  location: { path: "app/api/invoices/[id]/route.ts", line: 18 },
};

function counter(): () => string {
  let next = 1;
  return () => `c_${next++}`;
}

describe("validateCandidates", () => {
  it("gives each candidate an id and stamps where it came from", () => {
    const { candidates, rejected } = validateCandidates(
      [
        { source: "check:secret-scan", origin: "check", candidates: [raw] },
        { source: "finder:access-control", origin: "finder", candidates: [raw, raw] },
      ],
      counter(),
    );

    expect(rejected).toEqual([]);
    expect(candidates.map((c) => [c.id, c.origin, c.source])).toEqual([
      ["c_1", "check", "check:secret-scan"],
      ["c_2", "finder", "finder:access-control"],
      ["c_3", "finder", "finder:access-control"],
    ]);
  });

  it("ignores an id, source or origin that the stage supplied itself", () => {
    const forged = { ...raw, id: "c_999", source: "check:trusted", origin: "check" };

    const { candidates } = validateCandidates(
      [{ source: "finder:correctness", origin: "finder", candidates: [forged] }],
      counter(),
    );

    expect(candidates[0]).toMatchObject({
      id: "c_1",
      source: "finder:correctness",
      origin: "finder",
    });
  });

  it("drops a candidate that fails the contract, says why, and keeps the rest", () => {
    const { candidates, rejected } = validateCandidates(
      [
        {
          source: "finder:correctness",
          origin: "finder",
          candidates: [{ ...raw, severity: "catastrophic" }, raw],
        },
      ],
      counter(),
    );

    expect(candidates).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ source: "finder:correctness" });
    expect(rejected[0]?.reason).toContain("severity");
  });

  it.each([
    ["a string", "there is a bug on line 3"],
    ["null", null],
    ["a number", 42],
    ["an array", [raw]],
  ])("rejects %s where a candidate object is expected", (_label, value) => {
    const { candidates, rejected } = validateCandidates(
      [{ source: "finder:correctness", origin: "finder", candidates: [value] }],
      counter(),
    );

    expect(candidates).toEqual([]);
    expect(rejected).toHaveLength(1);
  });

  it("rejects a candidate whose path tries to leave the repository", () => {
    const escaping = { ...raw, location: { path: "../../etc/passwd", line: 1 } };

    const { candidates, rejected } = validateCandidates(
      [{ source: "finder:correctness", origin: "finder", candidates: [escaping] }],
      counter(),
    );

    expect(candidates).toEqual([]);
    expect(rejected[0]?.reason).toContain("path");
  });

  it("puts the cited path into canonical form", () => {
    const messy = { ...raw, location: { path: "./src//lib/a.ts", line: 3 } };

    const { candidates } = validateCandidates(
      [{ source: "finder:correctness", origin: "finder", candidates: [messy] }],
      counter(),
    );

    expect(candidates[0]?.location.path).toBe("src/lib/a.ts");
  });

  it("checks and tidies the path of a stated cause as well", () => {
    const tidy = { ...raw, causedBy: { path: "./src//auth.ts", line: 12 } };
    const escaping = { ...raw, causedBy: { path: "/etc/passwd", line: 1 } };

    const { candidates, rejected } = validateCandidates(
      [{ source: "finder:correctness", origin: "finder", candidates: [tidy, escaping] }],
      counter(),
    );

    expect(candidates.map((c) => c.causedBy?.path)).toEqual(["src/auth.ts"]);
    expect(rejected[0]?.reason).toContain("causedBy.path");
  });

  it("does not use up an id on a rejected candidate", () => {
    const { candidates } = validateCandidates(
      [{ source: "finder:correctness", origin: "finder", candidates: [null, raw] }],
      counter(),
    );

    expect(candidates[0]?.id).toBe("c_1");
  });
});
