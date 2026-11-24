import { describe, expect, it } from "vitest";
import { validatePath } from "./path.ts";

describe("validatePath", () => {
  it.each([
    ["src/a.ts", "src/a.ts"],
    ["./src/a.ts", "src/a.ts"],
    ["src//lib///a.ts", "src/lib/a.ts"],
    ["src/lib/", "src/lib"],
    ["src/./a.ts", "src/a.ts"],
    // Dots inside a name are just a name.
    ["..hidden/file", "..hidden/file"],
    ["a/.../b", "a/.../b"],
    [".github/workflows/ci.yml", ".github/workflows/ci.yml"],
  ])("accepts %j and normalises it to %j", (input, expected) => {
    expect(validatePath(input)).toEqual({ ok: true, path: expected });
  });

  it.each([
    ["an empty path", ""],
    ["an absolute path", "/etc/passwd"],
    ["a parent reference at the start", "../secrets.txt"],
    ["a parent reference in the middle", "src/../../secrets.txt"],
    ["a parent reference at the end", "src/.."],
    ["a leading dash", "-rf"],
    ["a NUL byte", "src/a.ts\0.png"],
    ["a newline", "src/a.ts\nb.ts"],
    ["a path that is too long", "a/".repeat(3000)],
  ])("refuses %s", (_label, input) => {
    expect(validatePath(input)).toMatchObject({ ok: false });
  });

  it("refuses the repository root unless the caller allows it", () => {
    expect(validatePath(".")).toMatchObject({ ok: false });
    expect(validatePath(".", { allowRoot: true })).toEqual({ ok: true, path: "" });
    expect(validatePath("", { allowRoot: true })).toEqual({ ok: true, path: "" });
  });
});
