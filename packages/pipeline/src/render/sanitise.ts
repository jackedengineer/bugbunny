/**
 * Makes text that came from a model or a repository safe to post as a comment
 * on a pull request.
 *
 * Such text is untrusted twice over: a model can be talked into writing
 * anything, and file names and code are written by whoever opened the pull
 * request. Posted as it is, it could notify people, load a remote image that
 * carries data out in its address, link to a look-alike sign-in page, or dress
 * itself up as the verdict.
 *
 * The approach is to leave nothing live rather than to hunt for bad patterns:
 *
 * - Outside code, every `<` and `&` is written as a character reference, so no
 *   HTML, comment or smuggled `&#64;` survives. Nothing is "stripped", which a
 *   nested tag could survive.
 * - Code is left exactly as written, because it is inert. The danger there is
 *   disagreeing with GitHub about where code starts and ends, so the output is
 *   written so that it can be read only one way: fences are re-emitted in a
 *   fixed form and closed, and a backtick with no partner on its own line is
 *   escaped so that it cannot pair with one on another line.
 * - Links survive only as `https` links to a host on the allowlist. Every
 *   other address is shown as code, which GitHub does not turn into a link.
 */

export const TRUNCATION_MARK = "… [truncated]";

export interface SanitiseOptions {
  /** The text is cut to this many characters before it is made safe. */
  maxChars: number;
  /** Hosts a link may point to. Empty by default: no link survives. */
  allowedLinkHosts?: readonly string[];
}

/** A zero-width space as a character reference: breaks a mention without changing how it reads. */
const BREAK = "&#8203;";

const ASCII_PUNCTUATION = new Set("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~");

function isHidden(code: number): boolean {
  return (
    code === 0x00ad || // soft hyphen
    code === 0x061c || // Arabic letter mark
    code === 0x180e || // Mongolian vowel separator
    (code >= 0x200b && code <= 0x200f) || // zero-width characters and direction marks
    (code >= 0x2028 && code <= 0x202e) || // line separators and direction overrides
    (code >= 0x2060 && code <= 0x206f) || // word joiner, invisible operators, isolates
    code === 0xfeff || // byte-order mark
    (code >= 0xd800 && code <= 0xdfff) || // half of a two-part character
    (code >= 0xe0000 && code <= 0xe007f) // invisible "tag" characters
  );
}

/**
 * Removes control characters and characters that cannot be seen, and makes
 * every line break a plain newline. Hidden characters are how instructions
 * are smuggled past a reader and how a file name is made to read backwards.
 */
export function stripUnseen(text: string): string {
  let out = "";
  for (const char of text.replace(/\r\n?/g, "\n")) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x0a || code === 0x09) out += char;
    else if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || isHidden(code)) continue;
    else out += char;
  }
  return out;
}

function cut(text: string, maxChars: number): { text: string; wasCut: boolean } {
  if (text.length <= maxChars) return { text, wasCut: false };
  let kept = text.slice(0, Math.max(0, maxChars));
  // Do not leave the first half of a two-part character behind.
  const last = kept.charCodeAt(kept.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) kept = kept.slice(0, -1);
  return { text: kept, wasCut: true };
}

/**
 * Wraps text in a code span, so that none of it is read as Markdown. The
 * delimiter is made longer than any run of backticks inside, which is the one
 * thing that could end the span early.
 */
export function codeSpan(text: string, maxChars = 200): string {
  const oneLine = stripUnseen(text).replace(/\s+/g, " ").trim();
  if (oneLine === "") return "(empty)";
  const shortened = cut(oneLine, maxChars);
  const body = shortened.wasCut ? `${shortened.text}${TRUNCATION_MARK}` : shortened.text;
  const longestRun = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const delimiter = "`".repeat(longestRun + 1);
  const pad = body.startsWith("`") || body.endsWith("`") ? " " : "";
  return `${delimiter}${pad}${body}${pad}${delimiter}`;
}

/** A stretch of one line: either finished output, or text still to be made safe. */
interface Piece {
  text: string;
  done: boolean;
}

/** Index of the next run of exactly `length` backticks at or after `from`, or -1. */
function findBacktickRun(line: string, from: number, length: number): number {
  let i = from;
  while (i < line.length) {
    if (line[i] !== "`") {
      i++;
      continue;
    }
    let run = 1;
    while (line[i + run] === "`") run++;
    if (run === length) return i;
    i += run;
  }
  return -1;
}

/**
 * Splits a line into code spans and the text between them, pairing backticks
 * the way GitHub does but only within the line. A run with no partner on the
 * line is escaped, so it cannot pair with a run on another line and quietly
 * turn text we treated as code into live Markdown, or the reverse.
 */
function splitCodeSpans(line: string): Piece[] {
  const pieces: Piece[] = [];
  let text = "";
  let i = 0;
  while (i < line.length) {
    const char = line.charAt(i);
    const next = line.charAt(i + 1);
    if (char === "\\" && ASCII_PUNCTUATION.has(next)) {
      // An escaped character, which may be an escaped backtick.
      text += char + next;
      i += 2;
      continue;
    }
    if (char !== "`") {
      text += char;
      i++;
      continue;
    }
    let run = 1;
    while (line[i + run] === "`") run++;
    const close = findBacktickRun(line, i + run, run);
    if (close === -1) {
      text += "\\`".repeat(run);
      i += run;
      continue;
    }
    if (text !== "") pieces.push({ text, done: false });
    text = "";
    pieces.push({ text: line.slice(i, close + run), done: true });
    i = close + run;
  }
  if (text !== "") pieces.push({ text, done: false });
  return pieces;
}

/** The address as it may be written into a link, or null when it may not be linked. */
export function allowedAddress(address: string, allowedHosts: readonly string[]): string | null {
  if (!/^https:\/\//i.test(address)) return null;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  if (!allowedHosts.includes(url.hostname.toLowerCase())) return null;
  // Written out again from the parsed form, with the three characters that
  // could end the link early or open a code span encoded.
  return url.href.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/`/g, "%60");
}

/** Index of the `[` that the `]` just after `text` closes, or -1. */
function matchingOpenBracket(text: string): number {
  let depth = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    if (i > 0 && text[i - 1] === "\\") continue;
    if (text[i] === "]") depth++;
    else if (text[i] === "[") {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

/**
 * Deals with `[text](address)`. A link to an allowed host is kept. Any other
 * becomes its text followed by the address as code.
 */
function splitLinks(source: string, allowedHosts: readonly string[]): Piece[] {
  // An image is fetched by everyone who opens the page, and its address can
  // carry data out. Without the "!" it is a link, and is judged as one.
  const text = source.replace(/!(?=\[)/g, "");
  const pieces: Piece[] = [];
  let pending = "";
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf("](", i);
    if (at === -1) break;
    pending += text.slice(i, at);

    // Find the ")" that closes the address.
    let depth = 1;
    let end = -1;
    for (let j = at + 2; j < text.length; j++) {
      const char = text[j];
      if (char === "\\") j++;
      else if (char === "(") depth++;
      else if (char === ")" && --depth === 0) {
        end = j;
        break;
      }
    }
    if (end === -1) {
      // No address to judge. A space between the brackets is enough to stop
      // this from being a link.
      pending += "] (";
      i = at + 2;
      continue;
    }

    const inside = text.slice(at + 2, end).trim();
    const address = inside.startsWith("<") ? inside.slice(1).split(">")[0] : inside.split(/\s/)[0];
    const allowed = allowedAddress(address ?? "", allowedHosts);
    if (allowed !== null) {
      pieces.push({ text: pending, done: false }, { text: `](${allowed})`, done: true });
      pending = "";
    } else {
      const open = matchingOpenBracket(pending);
      pending =
        open === -1 ? `${pending}] (` : `${pending.slice(0, open)}${pending.slice(open + 1)} (`;
      pieces.push({ text: pending, done: false }, { text: codeSpan(address ?? ""), done: true });
      pending = ")";
    }
    i = end + 1;
  }
  pending += text.slice(i);
  if (pending !== "") pieces.push({ text: pending, done: false });
  return pieces;
}

// Anything GitHub would turn into a link on sight: an address with a scheme,
// one starting "www.", or a mail address with its scheme. It stops at a
// backslash: taking one would split an escaped pair, and the backslash would
// then cancel the backtick that closes the code span the address is put in.
const BARE_ADDRESS = /(?:[a-z][a-z0-9+.-]{1,15}:\/\/|www\.|mailto:|xmpp:)[^\s<>"'`\\]*/gi;
const TRAILING_PUNCTUATION = /[.,;:!?*_~)\]]+$/;

/** Shows a bare address as code unless it points to an allowed host. */
function splitBareAddresses(text: string, allowedHosts: readonly string[]): Piece[] {
  const pieces: Piece[] = [];
  let from = 0;
  for (const match of text.matchAll(BARE_ADDRESS)) {
    const address = match[0].replace(TRAILING_PUNCTUATION, "");
    if (address === "") continue;
    const start = match.index;
    if (start > from) pieces.push({ text: text.slice(from, start), done: false });
    const allowed = allowedAddress(address, allowedHosts);
    // An allowed address is written between angle brackets, which says exactly
    // where it ends. Left bare, GitHub decides where it ends by rules of its
    // own, and whatever it left out would be live text we had not looked at.
    pieces.push({ text: allowed === null ? codeSpan(address, 500) : `<${allowed}>`, done: true });
    from = start + address.length;
  }
  if (from < text.length) pieces.push({ text: text.slice(from), done: false });
  return pieces;
}

function isLetterOrDigit(char: string): boolean {
  return /^[A-Za-z0-9]$/.test(char);
}

function isDigit(char: string): boolean {
  return char >= "0" && char <= "9" && char.length === 1;
}

/**
 * Makes plain text inert, one character at a time. By now it contains no code
 * span and no link, so everything left is either harmless formatting or one
 * of the characters handled here.
 */
function neutralise(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    let char = text.charAt(i);
    let escaped = false;
    if (char === "\\") {
      const next = text.charAt(i + 1);
      if (!ASCII_PUNCTUATION.has(next)) {
        // A backslash on its own. Written doubled, so that it can never
        // escape whatever this text is followed by.
        out += "\\\\";
        continue;
      }
      // An escaped character is still that character once rendered, so it is
      // judged like any other.
      escaped = true;
      char = next;
      i++;
    }
    const next = text.charAt(i + 1);
    if (char === "<") out += "&lt;";
    else if (char === "&") out += "&amp;";
    else if (char === "@" && isLetterOrDigit(next)) out += `@${BREAK}`;
    else if (char === "#" && isDigit(next)) out += `#${BREAK}`;
    else if (char === "-" && isDigit(next) && /gh$/i.test(text.slice(Math.max(0, i - 2), i))) {
      out += `-${BREAK}`;
    } else if (char === "]" && next === ":") {
      // "[label]: address" defines where a "[label]" link leads. The label may
      // run over several lines or sit behind a quote marker, so the one part
      // every definition must have is escaped wherever it appears.
      out += "\\]";
    } else if (char === "|") {
      // No table can form without a bare "|". Inside a table a "|" ends the
      // cell even in the middle of a code span, which would cut open the
      // spans that addresses are hidden in.
      out += "\\|";
    } else if (char === "$") out += "\\$";
    else out += escaped ? `\\${char}` : char;
  }
  return out;
}

// Blockquote and list markers a heading can hide behind.
const CONTAINERS = String.raw`(?:[ \t]*(?:>|[-+*]|\d{1,9}[.)])[ \t]+)*[ \t]*`;
const HEADING = new RegExp(`^(${CONTAINERS})(#{1,6})(?=[ \\t]|$)`);
const UNDERLINE = new RegExp(`^(${CONTAINERS})(=+|-+)[ \\t]*$`);

/** Makes one line of ordinary text safe. */
function sanitiseLine(source: string, allowedHosts: readonly string[]): string {
  // Untrusted text must not be able to add a heading, which could pose as the
  // verdict's own.
  const line = source.replace(HEADING, "$1\\$2").replace(UNDERLINE, "$1\\$2");

  let pieces = splitCodeSpans(line);
  for (const split of [splitLinks, splitBareAddresses]) {
    pieces = pieces.flatMap((piece) => (piece.done ? [piece] : split(piece.text, allowedHosts)));
  }
  let out = "";
  for (const piece of pieces) {
    const text = piece.done ? piece.text : neutralise(piece.text);
    // Two code spans side by side would run their backticks together into one
    // longer run, and the pairing GitHub sees would no longer be ours.
    if (out.endsWith("`") && text.startsWith("`")) out += " ";
    out += text;
  }
  return out;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** Languages GitHub draws as a diagram, a map or a formula instead of showing as code. */
const RENDERED_LANGUAGES = new Set(["mermaid", "math", "geojson", "topojson", "stl"]);

function languageOf(afterFence: string): string {
  const word = afterFence.trim().split(/\s/)[0] ?? "";
  const name = word.replace(/[^A-Za-z0-9_+-]/g, "").slice(0, 20);
  return RENDERED_LANGUAGES.has(name.toLowerCase()) ? "" : name;
}

/**
 * Makes several lines safe. Fenced code is passed through untouched between
 * fences written in a fixed form; everything else goes line by line.
 */
function sanitiseLines(
  text: string,
  allowedHosts: readonly string[],
): { text: string; endsInCode: boolean } {
  const out: string[] = [];
  let open: { char: string; length: number } | null = null;

  for (const line of text.split("\n")) {
    const fence = FENCE.exec(line);
    const marker = fence?.[1] ?? "";
    const rest = fence?.[2] ?? "";
    if (open) {
      const closes =
        marker.startsWith(open.char) && marker.length >= open.length && rest.trim() === "";
      if (closes) {
        out.push(open.char.repeat(open.length));
        open = null;
      } else {
        out.push(line);
      }
      continue;
    }
    // A backtick fence cannot have a backtick after it; GitHub reads such a
    // line as text, and so must this.
    if (fence && !(marker.startsWith("`") && rest.includes("`"))) {
      open = { char: marker.charAt(0), length: marker.length };
      out.push(`${marker}${languageOf(rest)}`);
      continue;
    }
    out.push(sanitiseLine(line, allowedHosts));
  }

  const endsInCode = open !== null;
  // A fence left open would swallow everything that follows it on the page.
  if (open) out.push(open.char.repeat(open.length));
  return { text: out.join("\n"), endsInCode };
}

/** Makes text of several lines safe: an explanation, a piece of evidence. */
export function sanitiseBlock(text: string, options: SanitiseOptions): string {
  const shortened = cut(stripUnseen(text), options.maxChars);
  const safe = sanitiseLines(shortened.text, options.allowedLinkHosts ?? []);
  if (!shortened.wasCut) return safe.text;
  return `${safe.text}${safe.endsInCode ? "\n" : ""}${TRUNCATION_MARK}`;
}

/** Makes text safe to place inside a line of our own: a title, a reason. */
export function sanitiseInline(text: string, options: SanitiseOptions): string {
  const oneLine = stripUnseen(text).replace(/\s+/g, " ").trim();
  const shortened = cut(oneLine, options.maxChars);
  const safe = sanitiseLine(shortened.text, options.allowedLinkHosts ?? []);
  return shortened.wasCut ? `${safe}${TRUNCATION_MARK}` : safe;
}
