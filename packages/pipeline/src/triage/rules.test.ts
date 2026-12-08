import { describe, expect, it } from "vitest";
import type { ChangedFile, ChangeSet } from "../diff/change-set.ts";
import { riskTagsFor } from "../diff/risk.ts";
import { triageByRules } from "./rules.ts";

function file(path: string, extra: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path,
    status: "modified",
    kind: "file",
    binary: false,
    modeChanged: false,
    addedLines: 3,
    removedLines: 1,
    riskTags: riskTagsFor(path),
    hunks: [],
    ...extra,
  };
}

function change(...files: ChangedFile[]): ChangeSet {
  return { fromSha: "a".repeat(40), headSha: "b".repeat(40), files };
}

const lockfile = file("pnpm-lock.yaml", { exclusion: "lockfile", riskTags: [] });

describe("triageByRules", () => {
  it("skips a change that touches nothing", () => {
    expect(triageByRules(change())).toEqual({ depth: "skip", reason: "nothing changed" });
  });

  it.each([
    ["only documentation", [file("README.md"), file("docs/guide.mdx")]],
    ["only excluded files", [lockfile]],
    ["documentation and excluded files", [file("CHANGELOG.md"), lockfile]],
  ])("skips a change with %s", (_label, files) => {
    expect(triageByRules(change(...files))).toEqual({
      depth: "skip",
      reason: "only documentation or excluded files changed",
    });
  });

  it("gives ordinary code a standard review", () => {
    expect(triageByRules(change(file("src/components/Button.tsx"), file("README.md")))).toEqual({
      depth: "standard",
      reason: "1 file to review, none on a high-risk path",
    });
  });

  it("gives a change on a high-risk path a deep review, and says which", () => {
    const decision = triageByRules(
      change(file("src/components/Button.tsx"), file("src/auth/login.ts")),
    );

    expect(decision).toEqual({
      depth: "deep",
      reason: "touches authentication: src/auth/login.ts",
    });
  });

  it("names every kind of risk it found, and at most three paths", () => {
    const decision = triageByRules(
      change(
        file("src/auth/a.ts"),
        file("src/auth/b.ts"),
        file("src/billing/charge.ts"),
        file("prisma/migrations/001_init/migration.sql"),
      ),
    );

    expect(decision.depth).toBe("deep");
    expect(decision.reason).toBe(
      "touches authentication, migrations, payments: prisma/migrations/001_init/migration.sql, src/auth/a.ts, src/auth/b.ts and 1 more",
    );
  });

  it("does not go deep for an API route alone", () => {
    expect(triageByRules(change(file("pages/api/users.ts"))).depth).toBe("standard");
  });

  it("reviews a change that only deletes code", () => {
    const deleted = file("src/legacy/old.ts", { status: "deleted", addedLines: 0 });

    expect(triageByRules(change(deleted)).depth).toBe("standard");
  });

  it("ignores files that are excluded or were left out by the size limit", () => {
    const leftOut = file("src/auth/login.ts", { notReviewed: true });
    const generated = file("src/billing/api.generated.ts", {
      exclusion: "generated file",
      riskTags: [],
    });

    expect(triageByRules(change(leftOut, generated, file("README.md"))).depth).toBe("skip");
  });
});
