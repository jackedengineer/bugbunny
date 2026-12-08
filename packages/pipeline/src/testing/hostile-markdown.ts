import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";

/**
 * Tools for checking sanitised text the way a reader meets it: rendered by a
 * real GitHub-flavoured Markdown renderer with raw HTML switched on, then
 * searched for anything live.
 */

export const ALLOWED_HOST = "ci.example.test";

export function render(markdown: string): string {
  return micromark(markdown, {
    allowDangerousHtml: true,
    allowDangerousProtocol: true,
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  });
}

// Fragments chosen to interact badly: things that open and close code, things
// that become links, things that hide the character before or after them.
export const ATOMS = [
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

export const OURS = '<b id="ours">mine</b>';

/**
 * Everything in a rendered page that untrusted text should not have been able
 * to produce. `ownTags` names the tags the caller put there itself.
 */
export function whatIsLive(html: string, ownTags: readonly string[] = []): string[] {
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
    } else if (/^h[1-6]$/i.test(name) && !ownTags.includes(name.toLowerCase())) {
      found.push(`heading: ${tag}`);
    } else if (!FORMATTING_TAGS.has(name.toLowerCase()) && !ownTags.includes(name.toLowerCase())) {
      found.push(`tag: ${tag}`);
    }
  }
  if (outsideCode.includes("<!--")) found.push("comment");
  // GitHub does not look for mentions inside a link, so the text of a link
  // that was allowed through is set aside first.
  const text = outsideCode.replace(/<a [^>]*>[\s\S]*?<\/a>/g, "").replace(/<[^>]+>/g, "");
  if (/(^|[^\w&;])@[A-Za-z0-9]/.test(text)) found.push("mention");
  return found;
}

/** A small repeatable generator, so a failure can be reproduced from its seed. */
export function generator(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state % below;
  };
}

export function hostileText(next: (below: number) => number): string {
  let text = "";
  const parts = 1 + next(14);
  for (let i = 0; i < parts; i++) text += ATOMS[next(ATOMS.length)];
  return text;
}
