import { describe, expect, it } from "vitest";
import { compileGlob } from "./glob.ts";

function matches(pattern: string, path: string): boolean {
  const compiled = compileGlob(pattern);
  if (!compiled.ok) throw new Error(compiled.message);
  return compiled.test(path);
}

describe("compileGlob", () => {
  it.each([
    ["**/*.ts", "a.ts", true],
    ["**/*.ts", "src/lib/deep/a.ts", true],
    ["**/*.ts", "src/a.tsx", false],
    ["src/*.ts", "src/a.ts", true],
    // A single star stays within one directory.
    ["src/*.ts", "src/lib/a.ts", false],
    ["src/**", "src/lib/a.ts", true],
    ["src/**/a.ts", "src/a.ts", true],
    ["src/**/a.ts", "src/x/y/a.ts", true],
    ["*.md", "README.md", true],
    ["*.md", "docs/README.md", false],
    ["src/**/*.{ts,tsx}", "src/ui/Button.tsx", true],
    ["src/**/*.{ts,tsx}", "src/ui/Button.jsx", false],
    ["file?.txt", "file1.txt", true],
    ["file?.txt", "file12.txt", false],
    ["file?.txt", "file/.txt", false],
  ])("%j against %j is %s", (pattern, path, expected) => {
    expect(matches(pattern, path)).toBe(expected);
  });

  it("matches inside dot-directories, which a code search needs to see", () => {
    expect(matches("**/*.yml", ".github/workflows/ci.yml")).toBe(true);
    expect(matches("src/**/*.ts", "src/.hidden/a.ts")).toBe(true);
  });

  it("treats characters that are special in a regular expression as plain text", () => {
    expect(matches("a+b(1).txt", "a+b(1).txt")).toBe(true);
    expect(matches("a+b(1).txt", "aab1.txt")).toBe(false);
    expect(matches("app/[id]/route.ts", "app/[id]/route.ts")).toBe(true);
    expect(matches("app/[id]/route.ts", "app/i/route.ts")).toBe(false);
  });

  it.each([
    ["an empty pattern", ""],
    ["a control character", "src/\n*.ts"],
    ["a pattern that is too long", "a".repeat(300)],
    ["an unclosed brace", "src/*.{ts,tsx"],
  ])("refuses %s", (_label, pattern) => {
    expect(compileGlob(pattern)).toMatchObject({ ok: false });
  });

  it("stays fast on a pattern with many double stars", () => {
    const path = `${"dir/".repeat(200)}file.ts`;
    const started = performance.now();

    matches("**/**/**/**/**/**/nomatch.js", path);

    expect(performance.now() - started).toBeLessThan(200);
  });
});
