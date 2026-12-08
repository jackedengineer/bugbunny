/**
 * The key formats the secret scan knows.
 *
 * Each pattern matches a format a provider publishes, with a fixed prefix or
 * marker. There is no entropy guessing: a string that merely looks random is
 * not reported, so what is reported is nearly always real.
 *
 * Every repetition is bounded. These run over text a stranger wrote, and an
 * open-ended repetition would let one long line stall the review.
 */
export interface SecretPattern {
  /** The kind half of the finding's category: `secret/<kind>`. */
  kind: string;
  /** How the format is named to a person, after "a" or "an". */
  name: string;
  regex: RegExp;
  /**
   * False when the match is only a marker that a secret follows, such as a
   * private key header, and can be shown in full.
   */
  matchIsSecret: boolean;
}

export const SECRET_PATTERNS: readonly SecretPattern[] = [
  {
    kind: "aws-access-key-id",
    name: "an AWS access key id",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    matchIsSecret: true,
  },
  {
    kind: "github-token",
    name: "a GitHub token",
    regex: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{60,255})\b/g,
    matchIsSecret: true,
  },
  {
    kind: "stripe-live-key",
    name: "a Stripe live key",
    regex: /\b[sr]k_live_[A-Za-z0-9]{24,255}\b/g,
    matchIsSecret: true,
  },
  {
    kind: "slack-token",
    name: "a Slack token",
    regex: /\bxox[abeoprs]-(?:[0-9]{6,20}-){1,4}[A-Za-z0-9]{16,255}\b/g,
    matchIsSecret: true,
  },
  {
    kind: "google-api-key",
    name: "a Google API key",
    regex: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g,
    matchIsSecret: true,
  },
  {
    kind: "anthropic-api-key",
    name: "an Anthropic API key",
    regex: /\bsk-ant-[A-Za-z0-9_-]{32,255}/g,
    matchIsSecret: true,
  },
  {
    kind: "openai-api-key",
    name: "an OpenAI API key",
    // OpenAI keys carry a fixed marker in the middle, which is what keeps this
    // from matching every string that starts with "sk-".
    regex: /\bsk-(?:(?:proj|svcacct|admin)-)?[A-Za-z0-9_-]{20,200}T3BlbkFJ[A-Za-z0-9_-]{20,200}/g,
    matchIsSecret: true,
  },
  {
    kind: "private-key",
    name: "a private key",
    regex: /-----BEGIN (?:(?:RSA|EC|DSA|OPENSSH|ENCRYPTED|PGP) )?PRIVATE KEY(?: BLOCK)?-----/g,
    matchIsSecret: false,
  },
];

const PLACEHOLDER_WORDS = /example|placeholder|changeme|redacted|dummy|sample|your/i;
const TAIL_CHARS = 16;
const MIN_DISTINCT_IN_TAIL = 4;

/**
 * True for the stand-ins that documentation and templates use in place of a
 * key: ones that say what they are ("EXAMPLE", "your key here"), and ones
 * that end in a run of the same few characters ("xxxxxxxx", "00000000").
 * A real key is random, so it does neither.
 */
export function isPlaceholder(match: string): boolean {
  if (PLACEHOLDER_WORDS.test(match)) return true;
  return new Set(match.slice(-TAIL_CHARS)).size < MIN_DISTINCT_IN_TAIL;
}
