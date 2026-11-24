import { describe, expect, it } from "vitest";
import { HIGH_RISK_TAGS, riskTagsFor } from "./risk.ts";

describe("riskTagsFor", () => {
  it.each([
    ["app/api/auth/login/route.ts", ["authentication", "api-route"]],
    ["src/lib/session.ts", ["authentication"]],
    ["middleware.ts", ["authentication"]],
    ["src/permissions/can-edit.ts", ["authorisation"]],
    ["supabase/policies/documents.sql", ["authorisation", "migrations"]],
    ["src/billing/stripe-webhook.ts", ["payments"]],
    ["app/(shop)/checkout/page.tsx", ["payments"]],
    ["prisma/migrations/20260101_init/migration.sql", ["migrations"]],
    ["drizzle/0003_add_users.sql", ["migrations"]],
    ["prisma/schema.prisma", ["migrations"]],
    [".env.example", ["configuration"]],
    ["next.config.mjs", ["configuration"]],
    [".github/workflows/ci.yml", ["configuration"]],
    ["Dockerfile", ["configuration"]],
    ["package.json", ["configuration"]],
    ["pages/api/users.ts", ["api-route"]],
    ["src/routes/users/+server.ts", ["api-route"]],
  ])("tags %s as %j", (path, expected) => {
    expect(riskTagsFor(path).sort()).toEqual([...expected].sort());
  });

  it.each([
    "src/components/Button.tsx",
    "README.md",
    // Words that only contain a risky word are not risky.
    "src/authors/list.ts",
    "src/utils/tokenize.ts",
    // Prose is never risky code, whatever its path says.
    "docs/auth/session-notes.md",
  ])("gives no tags to %s", (path) => {
    expect(riskTagsFor(path)).toEqual([]);
  });

  it("treats every tag except api-route as high risk", () => {
    expect([...HIGH_RISK_TAGS].sort()).toEqual([
      "authentication",
      "authorisation",
      "configuration",
      "migrations",
      "payments",
    ]);
  });
});
