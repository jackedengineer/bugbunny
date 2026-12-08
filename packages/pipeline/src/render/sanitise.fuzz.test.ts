import { describe, expect, it } from "vitest";
import {
  ALLOWED_HOST,
  generator,
  hostileText,
  OURS,
  render,
  whatIsLive,
} from "../testing/hostile-markdown.ts";
import { sanitiseBlock, sanitiseInline } from "./sanitise.ts";

/**
 * The sanitiser's own tests check what it writes. This one checks what a
 * reader would see: hostile text is sanitised, rendered by a real
 * GitHub-flavoured Markdown renderer with raw HTML switched on, and the
 * resulting page is searched for anything live.
 *
 * It exists because it found three ways through that the hand-written cases
 * had missed. Each is now a named case in sanitise.test.ts.
 */

// Enough to be worth running on every commit. Set BUGBUNNY_FUZZ_ROUNDS to dig deeper.
const ROUNDS = Number(process.env.BUGBUNNY_FUZZ_ROUNDS ?? 1_500);
// Generous, because a coverage run is several times slower.
const TIMEOUT_MS = 60_000 + ROUNDS * 5;
const options = { maxChars: 10_000, allowedLinkHosts: [ALLOWED_HOST] };

describe("sanitised text, as a reader would see it", () => {
  it("finds live content in the same text when it is not sanitised", () => {
    // Without this, a checker that never finds anything would look like a pass.
    const next = generator(2026);
    let caught = 0;
    for (let round = 0; round < 200; round++) {
      if (whatIsLive(render(`${hostileText(next)}\n\n${OURS}`)).length > 0) caught++;
    }
    expect(caught).toBeGreaterThan(150);
  });

  it.each([12345, 1, 777])(
    "leaves nothing live in a block (seed %i)",
    (seed) => {
      const next = generator(seed);
      for (let round = 0; round < ROUNDS; round++) {
        const input = hostileText(next);
        const output = sanitiseBlock(input, options);
        const live = whatIsLive(render(`before\n\n${output}\n\nafter ${OURS}`));
        expect(live, JSON.stringify({ input, output })).toEqual([]);
      }
    },
    TIMEOUT_MS,
  );

  it.each([12345, 1, 777])(
    "leaves nothing live inside a line of ours (seed %i)",
    (seed) => {
      const next = generator(seed);
      for (let round = 0; round < ROUNDS; round++) {
        const input = hostileText(next);
        const output = sanitiseInline(input, options);
        // Placed the way the verdict places a title: inside emphasis, with a
        // code span of ours later on the same line.
        const live = whatIsLive(render(`**${output}** at \`src/a.ts:1\`\n\nafter ${OURS}`));
        expect(live, JSON.stringify({ input, output })).toEqual([]);
      }
    },
    TIMEOUT_MS,
  );

  it(
    "leaves nothing live when the text is cut at any length",
    () => {
      const next = generator(99);
      for (let round = 0; round < ROUNDS; round++) {
        const input = hostileText(next);
        const maxChars = next(input.length + 1);
        const output = sanitiseBlock(input, { ...options, maxChars });
        const live = whatIsLive(render(`before\n\n${output}\n\nafter ${OURS}`));
        expect(live, JSON.stringify({ input, maxChars, output })).toEqual([]);
      }
    },
    TIMEOUT_MS,
  );
});
