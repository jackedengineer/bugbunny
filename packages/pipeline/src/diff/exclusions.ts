import type { ChangedFile } from "./change-set.ts";

/**
 * Files that are not worth a reviewer's attention. Every rule is data, so
 * adding one is a one-line change here and a test case.
 *
 * Rules err towards reviewing: a directory is excluded only on an exact name,
 * because skipping real source code is worse than reading a build artefact.
 */

const LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "Cargo.lock",
  "poetry.lock",
  "Pipfile.lock",
  "uv.lock",
  "Gemfile.lock",
  "composer.lock",
  "go.sum",
  "flake.lock",
]);

const VENDORED_OR_BUILD_DIRS = new Set([
  "node_modules",
  "bower_components",
  "vendor",
  "third_party",
  "dist",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  "coverage",
]);

const GENERATED_DIRS = new Set(["__generated__"]);

const NAME_RULES: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\.min\.(js|css)$/, reason: "minified file or source map" },
  { pattern: /\.map$/, reason: "minified file or source map" },
  { pattern: /\.snap$/, reason: "test snapshot" },
  { pattern: /\.(generated|gen)\.[a-z]+$/, reason: "generated file" },
  { pattern: /(_pb\.(js|ts|py)|\.pb\.go|_generated\.[a-z]+)$/, reason: "generated file" },
];

/**
 * A header comment that marks a file as machine-written. Matched only near the
 * top of a file, so source code that merely mentions these words is not skipped.
 */
export const GENERATED_MARKER =
  "@generated|code generated .* do not edit|auto-?generated|automatically generated";
export const GENERATED_MARKER_MAX_LINE = 10;

/** The reason a file is excluded on its path and type alone, or null to review it. */
export function exclusionByPath(
  file: Pick<ChangedFile, "path" | "kind" | "binary">,
): string | null {
  if (file.kind === "submodule") return "submodule";
  if (file.binary) return "binary file";

  const segments = file.path.split("/");
  const name = segments.at(-1) ?? "";
  const directories = segments.slice(0, -1);

  if (LOCKFILES.has(name)) return "lockfile";
  if (directories.some((dir) => VENDORED_OR_BUILD_DIRS.has(dir))) return "vendored or build output";
  if (directories.some((dir) => dir === "__snapshots__")) return "test snapshot";
  if (directories.some((dir) => GENERATED_DIRS.has(dir))) return "generated file";

  return NAME_RULES.find((rule) => rule.pattern.test(name))?.reason ?? null;
}
