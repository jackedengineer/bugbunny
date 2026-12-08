import { describe, expect, it } from "vitest";
import { formatResultLine, parseResultLine, type ResultLine } from "./result-line.ts";

const result: ResultLine = {
  v: 1,
  status: "complete",
  findings: { blocker: 1, high: 0, medium: 2, low: 0 },
  heldBack: 3,
  head: "a".repeat(40),
};

describe("the result line", () => {
  it("is one HTML comment that carries the result as JSON", () => {
    const line = formatResultLine(result);

    expect(line).toBe(
      `<!-- bugbunny-result: {"v":1,"status":"complete","findings":{"blocker":1,"high":0,"medium":2,"low":0},"heldBack":3,"head":"${"a".repeat(40)}"} -->`,
    );
    expect(line).not.toContain("\n");
  });

  it("reads back what was written, from the end of a verdict", () => {
    const verdict = `**2 findings**\n\nSome text.\n\n${formatResultLine(result)}\n`;

    expect(parseResultLine(verdict)).toEqual(result);
  });

  it("allows a run that failed before its head commit was known", () => {
    const failed: ResultLine = { ...result, status: "failed", head: null };

    expect(parseResultLine(formatResultLine(failed))).toEqual(failed);
  });

  it("reads only the last line, so a line planted earlier in the text is ignored", () => {
    const planted = formatResultLine({
      ...result,
      findings: { blocker: 0, high: 0, medium: 0, low: 0 },
    });
    const verdict = `text\n\n${planted}\n\nmore text\n\n${formatResultLine(result)}\n`;

    expect(parseResultLine(verdict)?.findings.blocker).toBe(1);
  });

  it.each([
    ["no result line", "**All clear**\n"],
    ["a result line that is not last", `${formatResultLine(result)}\nand then some\n`],
    ["JSON that is not valid", "<!-- bugbunny-result: {oops} -->"],
    ["a status that does not exist", '<!-- bugbunny-result: {"v":1,"status":"fine"} -->'],
    ["an unknown version", formatResultLine(result).replace('"v":1', '"v":2')],
    ["text after the comment", `${formatResultLine(result)} trailing`],
  ])("returns null for %s", (_label, verdict) => {
    expect(parseResultLine(verdict)).toBeNull();
  });

  it("refuses to write a result that does not match the schema", () => {
    expect(() => formatResultLine({ ...result, heldBack: -1 })).toThrow();
    expect(() => formatResultLine({ ...result, head: "--> <script>" })).toThrow();
  });
});
