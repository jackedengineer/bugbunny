import { describe, expect, it } from "vitest";
import { codeSpan, sanitiseBlock, sanitiseInline, TRUNCATION_MARK } from "./sanitise.ts";

const block = (text: string, allowedLinkHosts: string[] = []) =>
  sanitiseBlock(text, { maxChars: 10_000, allowedLinkHosts });

/** A zero-width space, written the way the sanitiser writes it. */
const ZW = "&#8203;";
const fence = "```";

describe("mentions and references", () => {
  it.each([
    ["@alice please look", `@${ZW}alice please look`],
    ["cc @acme/security", `cc @${ZW}acme/security`],
    ["(@bob)", `(@${ZW}bob)`],
    ["mail bob@example.test", `mail bob@${ZW}example.test`],
  ])("stops %j from notifying anyone", (input, expected) => {
    expect(block(input)).toBe(expected);
  });

  it("stops a mention written as a character reference", () => {
    // GitHub decodes &#64; to @ before it looks for mentions.
    const out = block("ping &#64;alice and &commat;bob and &#x40;carol");

    expect(out).not.toMatch(/&#64;|&commat;|&#x40;/);
    expect(out).toContain("&amp;#");
  });

  it.each([
    ["fixes #123", `fixes #${ZW}123`],
    ["see acme/app#45", `see acme/app#${ZW}45`],
    ["GH-77 again", `GH-${ZW}77 again`],
  ])("stops %j from linking to another issue", (input, expected) => {
    expect(block(input)).toBe(expected);
  });

  it("leaves a mention inside code alone, where it notifies nobody", () => {
    expect(block("run `npm i @scope/pkg` first")).toBe("run `npm i @scope/pkg` first");
  });
});

describe("raw HTML", () => {
  it.each([
    "<script>alert(1)</script>",
    '<img src="https://evil.example/pixel.png">',
    "<img src=x onerror=alert(1)>",
    "<!-- hidden instructions -->",
    "<details><summary>Approved</summary></details>",
    "<scr<script>ipt>alert(1)</scr</script>ipt>",
    "<https://evil.example/autolink>",
    '<a href="https://evil.example">click</a>',
    "<!-- bugbunny-result: {} -->",
  ])("makes %j inert", (input) => {
    const out = block(input);

    expect(out).not.toContain("<");
    expect(out).toContain("&lt;");
  });

  it("keeps angle brackets readable inside code, where they are inert", () => {
    expect(block("returns `Array<string>` here")).toBe("returns `Array<string>` here");
  });

  it("keeps a comparison readable", () => {
    expect(block("fails when a < b && c")).toBe("fails when a &lt; b &amp;&amp; c");
  });
});

describe("backtick tricks", () => {
  it("is not fooled by a code span that starts on the line above", () => {
    // GitHub pairs the first backtick with the one on the next line, which
    // leaves the image outside any code span.
    const out = block("`\na ` <img src=x> `");

    // The first backtick is escaped, so the two on the second line can only
    // pair with each other and the image stays inside code.
    expect(out).toBe("\\`\na ` <img src=x> `");
  });

  it("is not fooled by an escaped backtick", () => {
    const out = block("\\` <img src=x> `");

    expect(out).not.toContain("<img");
  });

  it("is not fooled by backtick runs of different lengths", () => {
    const out = block("`` <img src=x> ` <b>bold</b> ``` <i>x</i>");

    expect(out).not.toMatch(/<(img|b|i)\b/);
  });

  it("keeps a code span it adds apart from one that was already there", () => {
    // Side by side, the backticks would merge into one run of three and the
    // address would fall outside any code span.
    expect(block("https://evil.example/x``a``")).toBe("`https://evil.example/x` ``a``");
    expect(block("``a``www.evil.example")).toBe("``a`` `www.evil.example`");
  });

  it("escapes a backtick that has no partner on its line", () => {
    expect(block("a ` b")).toBe("a \\` b");
  });
});

describe("images and links", () => {
  it("removes an image, keeping its description", () => {
    const out = block("![build status](https://evil.example/track.png?id=secret)");

    expect(out).not.toContain("![");
    expect(out).not.toContain("](");
    expect(out).toBe("build status (`https://evil.example/track.png?id=secret`)");
  });

  it("turns a link to an unknown host into text", () => {
    expect(block("see [the docs](https://evil.example/login) now")).toBe(
      "see the docs (`https://evil.example/login`) now",
    );
  });

  it("keeps a link to a host on the allowlist", () => {
    expect(block("see [the run](https://ci.example.test/runs/1)", ["ci.example.test"])).toBe(
      "see [the run](https://ci.example.test/runs/1)",
    );
  });

  it.each([
    ["plain http", "[x](http://ci.example.test/a)"],
    ["a host that only starts like an allowed one", "[x](https://ci.example.test.evil.example/a)"],
    ["an allowed host used as a user name", "[x](https://ci.example.test@evil.example/a)"],
    ["a script URL", "[x](javascript:alert(1))"],
    ["a data URL", "[x](data:text/html,hello)"],
    ["a relative link", "[x](/settings/tokens)"],
    ["a link with a title", '[x](https://evil.example/a "ci.example.test")'],
    ["a link in angle brackets", "[x](<https://evil.example/a b>)"],
    ["a link whose address is on the next line", "[x](\nhttps://evil.example/a)"],
    ["a nested link", "[[x](https://evil.example/a)](https://evil.example/b)"],
  ])("does not keep %s", (_label, input) => {
    const out = block(input, ["ci.example.test"]);

    expect(out).not.toContain("](");
  });

  it("disarms a reference-style link by removing its definition", () => {
    const out = block("see [the docs][1]\n\n[1]: https://evil.example/login");

    expect(out).toBe("see [the docs][1]\n\n[1\\]: `https://evil.example/login`");
  });

  it.each([
    ["behind a quote marker", "> [1]: https://evil.example/login"],
    ["with a label that runs over two lines", "[the\ndocs]: https://evil.example/login"],
    ["with its address on the next line", "[1]:\nhttps://evil.example/login"],
  ])("disarms a definition %s", (_label, input) => {
    expect(block(input)).not.toMatch(/(^|[^\\])\]:/);
  });

  it.each([
    ["https://evil.example/a?b=c", "`https://evil.example/a?b=c`"],
    ["visit www.evil.example today", "visit `www.evil.example` today"],
    ["HTTP://EVIL.EXAMPLE/x", "`HTTP://EVIL.EXAMPLE/x`"],
    ["ftp://evil.example/file", "`ftp://evil.example/file`"],
    ["write to mailto:a@evil.example", "write to `mailto:a@evil.example`"],
  ])("stops the bare address in %j from becoming a link", (input, expected) => {
    expect(block(input)).toBe(expected);
  });

  it("keeps a bare address on the allowlist", () => {
    expect(block("run: https://ci.example.test/runs/1", ["ci.example.test"])).toBe(
      "run: <https://ci.example.test/runs/1>",
    );
  });

  it("says exactly where an allowed bare address ends", () => {
    // GitHub would end the bare address at the "!", leaving a live mention.
    expect(block("https://ci.example.test/run/2!@alice", ["ci.example.test"])).toBe(
      "<https://ci.example.test/run/2!@alice>",
    );
  });

  it("does not let a table split the code span an address is hidden in", () => {
    const out = block("| a |\n|---|\nhttps://evil.example/x|y");

    expect(out).toBe("\\| a \\|\n\\|---\\|\n`https://evil.example/x|y`");
  });
});

describe("code fences", () => {
  it("leaves the inside of a fence exactly as written", () => {
    const text = `${fence}ts\nconst a: Array<string> = []; // @alice #1 https://evil.example\n${fence}`;

    expect(block(text)).toBe(text);
  });

  it("closes a fence that was left open", () => {
    expect(block(`${fence}js\nlet a = 1;`)).toBe(`${fence}js\nlet a = 1;\n${fence}`);
  });

  it("treats what follows a closed fence as ordinary text again", () => {
    const out = block(`${fence}\ncode\n${fence}\n<img src=x>`);

    expect(out).toBe(`${fence}\ncode\n${fence}\n&lt;img src=x>`);
  });

  it("does not let a shorter fence close a longer one", () => {
    const text = `\`\`\`\`\n${fence}\n<b>still code</b>\n\`\`\`\``;

    expect(block(text)).toBe(text);
  });

  it("handles fences made of tildes", () => {
    expect(block("~~~\n<b>code</b>")).toBe("~~~\n<b>code</b>\n~~~");
  });

  it.each(["mermaid", "math", "geojson", "topojson", "stl"])(
    "does not let a %s block render as anything but code",
    (language) => {
      expect(block(`${fence}${language}\nx\n${fence}`)).toBe(`${fence}\nx\n${fence}`);
    },
  );

  it("reduces whatever follows the opening fence to a plain language name", () => {
    expect(block(`${fence}js <img src=x> {onload}\nx\n${fence}`)).toBe(`${fence}js\nx\n${fence}`);
  });

  it("stops inline maths from rendering", () => {
    expect(block("costs $x^2$ dollars")).toBe("costs \\$x^2\\$ dollars");
  });
});

describe("headings", () => {
  it.each([
    ["# All clear", "\\# All clear"],
    ["  ## Approved", "  \\## Approved"],
    ["Approved\n===", "Approved\n\\==="],
    ["Approved\n---", "Approved\n\\---"],
  ])("does not let %j pose as part of the verdict", (input, expected) => {
    expect(block(input)).toBe(expected);
  });
});

describe("headings behind another marker", () => {
  it.each([
    ["> # All clear", "> \\# All clear"],
    ["- ## Approved", "- \\## Approved"],
    ["1. # Approved", "1. \\# Approved"],
  ])("does not let %j through either", (input, expected) => {
    expect(block(input)).toBe(expected);
  });
});

describe("backslashes", () => {
  it("does not let a backslash cancel the code span that hides an address", () => {
    // Left alone, the backslash would escape the opening backtick we add,
    // and the address would be a link again.
    const out = block("a\\https://evil.example/x");

    expect(out).toBe("a\\\\`https://evil.example/x`");
  });

  it("still neutralises a character that was escaped", () => {
    expect(block("\\@alice \\<b> \\#12 \\$x")).toBe(`@${ZW}alice &lt;b> #${ZW}12 \\$x`);
  });

  it("keeps an ordinary escape as it was", () => {
    expect(block("2 \\* 3 and \\_not emphasis\\_")).toBe("2 \\* 3 and \\_not emphasis\\_");
  });
});

describe("characters that cannot be seen", () => {
  it("removes control characters and keeps line breaks and tabs", () => {
    expect(block("a\u0000b\u001b[31mc\u0007\r\nd\te")).toBe("ab[31mc\nd\te");
  });

  it("removes characters that hide or reorder text", () => {
    // A zero-width space, a right-to-left override, a byte-order mark, and
    // two invisible "tag" characters used to smuggle instructions.
    const hidden = `safe​‮txt.exe﻿${String.fromCodePoint(0xe0041, 0xe0042)}!`;

    expect(block(hidden)).toBe("safetxt.exe!");
  });
});

describe("length", () => {
  it("leaves text within its limit alone", () => {
    expect(sanitiseBlock("short", { maxChars: 5 })).toBe("short");
  });

  it("cuts text over its limit and says so", () => {
    expect(sanitiseBlock("abcdefghij", { maxChars: 4 })).toBe(`abcd${TRUNCATION_MARK}`);
  });

  it("still closes a fence when the cut falls inside it", () => {
    const out = sanitiseBlock(`${fence}\n${"x".repeat(100)}\n${fence}`, { maxChars: 20 });

    // The mark goes after the closing fence, where it reads as a note and not as code.
    expect(out.endsWith(`\n${fence}\n${TRUNCATION_MARK}`)).toBe(true);
  });

  it("does not leave half of a two-part character at the cut", () => {
    const out = sanitiseBlock("ab😀cd", { maxChars: 3 });

    expect(out).toBe(`ab${TRUNCATION_MARK}`);
  });
});

describe("sanitiseInline", () => {
  const inline = (text: string) => sanitiseInline(text, { maxChars: 200 });

  it("puts text on one line", () => {
    expect(inline("first\n\n  second\tthird ")).toBe("first second third");
  });

  it("cannot open a fence or a heading", () => {
    expect(inline(`${fence}js`)).toBe("\\`\\`\\`js");
    expect(inline("# Approved")).toBe("\\# Approved");
  });

  it("applies the same rules as a block", () => {
    expect(inline("@alice <b>see</b> [x](https://evil.example)")).toBe(
      `@${ZW}alice &lt;b>see&lt;/b> x (\`https://evil.example\`)`,
    );
  });

  it("cuts and marks text over its limit", () => {
    expect(sanitiseInline("a".repeat(50), { maxChars: 10 })).toBe(
      `${"a".repeat(10)}${TRUNCATION_MARK}`,
    );
  });
});

describe("codeSpan", () => {
  it("wraps text so that none of it is read as Markdown", () => {
    expect(codeSpan("src/@types/<b>.ts")).toBe("`src/@types/<b>.ts`");
  });

  it("cannot be closed early by backticks in the text", () => {
    expect(codeSpan("a`b``c")).toBe("```a`b``c```");
    expect(codeSpan("`edge`")).toBe("`` `edge` ``");
  });

  it("keeps the text on one line and drops what cannot be seen", () => {
    expect(codeSpan("a\nb\u0000c‮")).toBe("`a bc`");
  });

  it("cuts long text and says so", () => {
    expect(codeSpan("x".repeat(30), 10)).toBe(`\`${"x".repeat(10)}${TRUNCATION_MARK}\``);
  });

  it("never returns an empty span", () => {
    expect(codeSpan("")).toBe("(empty)");
  });
});
