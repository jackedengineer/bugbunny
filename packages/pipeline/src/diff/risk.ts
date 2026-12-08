/**
 * Tags a path with the kinds of risk a change to it carries. Triage uses the
 * tags to decide how deep to look, and the size limit uses them to decide what
 * to keep.
 *
 * Matching is on whole words in the path, so "authors" is not "auth". Rules err
 * towards tagging: a needless deep review costs tokens, a missed one costs a bug.
 */

export type RiskTag =
  | "authentication"
  | "authorisation"
  | "payments"
  | "migrations"
  | "configuration"
  | "api-route";

/** A change touching any of these gets the deeper review. */
export const HIGH_RISK_TAGS: ReadonlySet<RiskTag> = new Set([
  "authentication",
  "authorisation",
  "payments",
  "migrations",
  "configuration",
]);

interface RiskRule {
  tag: RiskTag;
  /** Whole words anywhere in the path. */
  words?: string[];
  /** Tested against the full path. */
  patterns?: RegExp[];
}

const RULES: RiskRule[] = [
  {
    tag: "authentication",
    words: [
      "auth",
      "login",
      "logout",
      "signin",
      "signup",
      "session",
      "sessions",
      "oauth",
      "sso",
      "password",
      "passwords",
      "jwt",
      "token",
      "tokens",
      "middleware",
    ],
  },
  {
    tag: "authorisation",
    words: [
      "authz",
      "permission",
      "permissions",
      "policy",
      "policies",
      "rbac",
      "acl",
      "role",
      "roles",
      "guard",
      "guards",
      "rls",
    ],
  },
  {
    tag: "payments",
    words: [
      "payment",
      "payments",
      "billing",
      "checkout",
      "stripe",
      "paddle",
      "invoice",
      "invoices",
      "subscription",
      "subscriptions",
    ],
  },
  {
    tag: "migrations",
    words: ["migration", "migrations", "drizzle"],
    patterns: [/\.sql$/, /(^|\/)schema\.prisma$/],
  },
  {
    tag: "configuration",
    patterns: [
      /(^|\/)\.env(\.|$)/,
      /(^|\/)(next|nuxt|vite|svelte|astro)\.config\.[a-z]+$/,
      /(^|\/)(vercel|firebase|package)\.json$/,
      /(^|\/)(netlify|wrangler)\.(toml|jsonc?)$/,
      /(^|\/)Dockerfile[^/]*$/,
      /(^|\/)docker-compose[^/]*\.ya?ml$/,
      /(^|\/)\.github\/workflows\//,
      /(^|\/)(firestore|storage)\.rules$/,
    ],
  },
  {
    tag: "api-route",
    words: ["api", "route", "routes", "controller", "controllers", "handler", "handlers", "trpc"],
  },
];

const PROSE = /\.(md|mdx|txt|rst)$/;

/** Documentation and other prose: never risky code, and nothing for a code reviewer to do. */
export function isProse(path: string): boolean {
  return PROSE.test(path);
}

export function riskTagsFor(path: string): RiskTag[] {
  if (isProse(path)) return [];
  const words = new Set(path.toLowerCase().split(/[^a-z0-9]+/));
  return RULES.filter(
    (rule) =>
      rule.words?.some((word) => words.has(word)) ||
      rule.patterns?.some((pattern) => pattern.test(path)),
  ).map((rule) => rule.tag);
}
