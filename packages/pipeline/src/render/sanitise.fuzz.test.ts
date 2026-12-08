import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { describe, expect, it } from "vitest";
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

const ALLOWED_HOST = "ci.example.test";

function render(markdown: string): string {
  return micromark(markdown, {
    allowDangerousHtml: true,
    allowDangerousProtocol: true,
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  });
}

// Fragments chosen to interact badly: things that open and close code, things
// that become links, things that hide the character before or after them.
const ATOMS = [
  "<img src=x onerror=alert(1)>",
  "<script>x</script>",
  "<!-- c -->",
  "<details>",
  "</details>",
  "<b>",
  '<a href="https://evil.example">',
  "`",
  "``",
  "```",
  "~~~",
  "`a`",
  "``a``",
  "\\",
  "\\\\",
  "\\`",
  "\n",
  "\n\n",
  "\r\n",
  "\t",
  "    ",
  "  ",
  " ",
  "text",
  "[a](https://evil.example)",
  "![i](https://evil.example/p.png)",
  "[x](javascript:alert(1))",
  "[x](<https://evil.example>)",
  `[ok](https://${ALLOWED_HOST}/run/1)`,
  `https://${ALLOWED_HOST}/run/2`,
  "https://evil.example/x",
  "http://evil.example",
  "HTTPS://EVIL.EXAMPLE",
  "www.evil.example",
  "ftp://evil.example/f",
  "mailto:a@b.co",
  "javascript:alert(1)",
  "<https://evil.example>",
  "[r]: https://evil.example",
  "[x]: <https://evil.example>",
  "[a\nb]: https://evil.example",
  "[a\nb]",
  "[a b]",
  "[r]",
  "[a][r]",
  "[^1]",
  "[^1]: note",
  "]:",
  ":",
  "@alice",
  "a@b.co",
  "&#64;bob",
  "&lt;b&gt;",
  "&#x3C;img&#x3E;",
  "#12",
  "# H",
  "===",
  "---",
  "> ",
  "- ",
  "1. ",
  "- [ ] ",
  "| a |\n|---|\n",
  "(",
  ")",
  "[",
  "]",
  "!",
  "<",
  ">",
  "*",
  "**",
  "_",
  "~~",
  "|",
  "$x$",
  "​",
];

/** Tags that formatting alone can produce. Anything else came from raw HTML. */
const FORMATTING_TAGS = new Set([
  ..."p code pre em strong del ul ol li blockquote br hr".split(" "),
  ..."table thead tbody tr th td input sup section".split(" "),
]);

const OURS = '<b id="ours">mine</b>';

function whatIsLive(html: string): string[] {
  const found: string[] = [];
  // The marker we put after the untrusted text must still be there, as HTML:
  // if it is not, the text swallowed what followed it.
  if (!html.includes(OURS)) found.push("the text that follows was swallowed");
  // Code is inert, so only what is outside it matters.
  const outsideCode = html
    .replace(OURS, "")
    .replace(/<pre>[\s\S]*?<\/pre>/g, "")
    .replace(/<code>[\s\S]*?<\/code>/g, "");
  for (const [tag, name = ""] of outsideCode.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g)) {
    if (name.toLowerCase() === "a") {
      const isAllowed = tag.startsWith(`<a href="https://${ALLOWED_HOST}/`) || tag === "</a>";
      if (!isAllowed) found.push(`link: ${tag}`);
    } else if (/^h[1-6]$/i.test(name)) found.push(`heading: ${tag}`);
    else if (!FORMATTING_TAGS.has(name.toLowerCase())) found.push(`tag: ${tag}`);
  }
  if (outsideCode.includes("<!--")) found.push("comment");
  // GitHub does not look for mentions inside a link, so the text of a link
  // that was allowed through is set aside first.
  const text = outsideCode.replace(/<a [^>]*>[\s\S]*?<\/a>/g, "").replace(/<[^>]+>/g, "");
  if (/(^|[^\w&;])@[A-Za-z0-9]/.test(text)) found.push("mention");
  return found;
}

/** A small repeatable generator, so a failure can be reproduced from its seed. */
function generator(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state % below;
  };
}

function hostileText(next: (below: number) => number): string {
  let text = "";
  const parts = 1 + next(14);
  for (let i = 0; i < parts; i++) text += ATOMS[next(ATOMS.length)];
  return text;
}

// Enough to be worth running on every commit. Set BUGBUNNY_FUZZ_ROUNDS to dig deeper.
const ROUNDS = Number(process.env.BUGBUNNY_FUZZ_ROUNDS ?? 1_500);
const TIMEOUT_MS = 5_000 + ROUNDS * 2;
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
