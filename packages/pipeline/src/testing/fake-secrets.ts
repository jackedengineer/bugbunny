/**
 * Key-shaped strings for tests, put together at run time.
 *
 * Nothing in this file, or in any test that uses it, is a complete key-shaped
 * string as written: a secret scanner run over this repository must stay
 * quiet, and so must ours when it reviews itself.
 */

const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";

/** A varied, repeatable run of characters from `alphabet`. Not random, and not a real key. */
function body(length: number, alphabet: string, seed = 3): string {
  let out = "";
  for (let i = 0; i < length; i++) out += alphabet[(seed + i * 7) % alphabet.length];
  return out;
}

const ALNUM = UPPER + LOWER + DIGITS;
const dashes = "-".repeat(5);

export const fakeSecret = {
  awsAccessKeyId: () => ["AK", "IA"].join("") + body(16, UPPER + DIGITS),
  githubToken: () => `${["gh", "p"].join("")}_${body(36, ALNUM)}`,
  githubFineGrainedToken: () => `${["github", "pat"].join("_")}_${body(82, `${ALNUM}_`)}`,
  stripeLiveKey: () => `${["sk", "live"].join("_")}_${body(24, ALNUM)}`,
  slackToken: () =>
    `${["xo", "xb"].join("")}-${body(12, DIGITS)}-${body(13, DIGITS, 5)}-${body(24, ALNUM)}`,
  googleApiKey: () => ["AI", "za"].join("") + body(35, ALNUM),
  anthropicKey: () => `${["sk", "ant"].join("-")}-api03-${body(80, ALNUM)}`,
  openAiKey: () =>
    `${["sk", "proj"].join("-")}-${body(40, ALNUM)}${["T3Blbk", "FJ"].join("")}${body(40, ALNUM, 9)}`,
  openAiLegacyKey: () => `sk-${body(20, ALNUM)}${["T3Blbk", "FJ"].join("")}${body(20, ALNUM, 9)}`,
  privateKeyHeader: (kind = "RSA ") => `${dashes}BEGIN ${kind}PRIVATE ${"KEY"}${dashes}`,
};

export { body as fakeBody };
