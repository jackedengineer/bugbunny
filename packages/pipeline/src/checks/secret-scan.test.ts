import { Candidate, type TraceEvent } from "@bugbunny/shared";
import { afterEach, describe, expect, it } from "vitest";
import { computeChangeSet } from "../diff/compute.ts";
import { createReview } from "../review.ts";
import type { Runtime } from "../runtime/types.ts";
import type { StageContext } from "../stages.ts";
import { fakeBody, fakeSecret } from "../testing/fake-secrets.ts";
import { createFixtureRepo, type FixtureRepo } from "../testing/fixture-repo.ts";
import { createTraceWriter } from "../trace/writer.ts";
import { findSecrets, maskSecret, secretScan } from "./secret-scan.ts";

const repos: FixtureRepo[] = [];
afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => repo.cleanup()));
});

async function fixture(...args: Parameters<typeof createFixtureRepo>): Promise<FixtureRepo> {
  const repo = await createFixtureRepo(...args);
  repos.push(repo);
  return repo;
}

/** Runs the check over the change between the last two commits of a fixture. */
async function scan(repo: FixtureRepo) {
  const [from = "", head = ""] = repo.shas.slice(-2);
  const diff = await computeChangeSet(repo.path, from, head);
  if (!diff.ok) throw new Error(diff.message);
  const ctx: StageContext = {
    runtime: {} as Runtime,
    changeSet: diff.changeSet,
    depth: "standard",
    trace: createTraceWriter({ runId: "run_test", now: () => new Date(0) }),
    signal: new AbortController().signal,
  };
  const { candidates } = await secretScan.run(ctx);
  return candidates as Array<
    Record<string, unknown> & { location: { path: string; line: number } }
  >;
}

const FORMATS: Array<[label: string, kind: string, make: () => string]> = [
  ["an AWS access key id", "aws-access-key-id", fakeSecret.awsAccessKeyId],
  ["a GitHub token", "github-token", fakeSecret.githubToken],
  ["a fine-grained GitHub token", "github-token", fakeSecret.githubFineGrainedToken],
  ["a Stripe live key", "stripe-live-key", fakeSecret.stripeLiveKey],
  ["a Slack token", "slack-token", fakeSecret.slackToken],
  ["a Google API key", "google-api-key", fakeSecret.googleApiKey],
  ["an Anthropic API key", "anthropic-api-key", fakeSecret.anthropicKey],
  ["an OpenAI API key", "openai-api-key", fakeSecret.openAiKey],
  ["an older OpenAI API key", "openai-api-key", fakeSecret.openAiLegacyKey],
  ["a private key header", "private-key", fakeSecret.privateKeyHeader],
  ["an OpenSSH private key header", "private-key", () => fakeSecret.privateKeyHeader("OPENSSH ")],
  ["a private key header with no algorithm", "private-key", () => fakeSecret.privateKeyHeader("")],
];

describe("findSecrets", () => {
  it.each(FORMATS)("recognises %s", (_label, kind, make) => {
    const found = findSecrets(`const value = "${make()}";`);

    expect(found.map((match) => match.kind)).toEqual([kind]);
  });

  it.each(FORMATS)("never returns the whole of %s", (_label, kind, make) => {
    const secret = make();

    const [match] = findSecrets(`export KEY=${secret}`);

    // A private key header only announces a secret, so it is shown as it is.
    if (kind === "private-key") {
      expect(match?.masked).toBe(secret);
      return;
    }
    expect(match?.masked.endsWith("********")).toBe(true);
    expect(secret.startsWith(match?.masked.replace(/\*+$/, "") ?? "?")).toBe(true);
    expect(JSON.stringify(match)).not.toContain(secret.slice(-12));
  });

  it.each([
    ["an AWS key id that is one character short", () => fakeSecret.awsAccessKeyId().slice(0, -1)],
    ["an AWS key id in lower case", () => fakeSecret.awsAccessKeyId().toLowerCase()],
    ["a GitHub token that is too short", () => fakeSecret.githubToken().slice(0, 24)],
    ["a Stripe test key", () => fakeSecret.stripeLiveKey().replace("live", "test")],
    ["a Stripe publishable key", () => `p${fakeSecret.stripeLiveKey().slice(1)}`],
    ["a Google key that is too short", () => fakeSecret.googleApiKey().slice(0, 30)],
    ["a Slack-like prefix with no token", () => "xoxb-is-how-bot-tokens-start"],
    [
      "an sk- string that is not an OpenAI key",
      () => `sk-${fakeBody(48, "abcdefghijklmnopqrstuvwxyz")}`,
    ],
    ["a public key header", () => fakeSecret.privateKeyHeader().replace("PRIVATE", "PUBLIC")],
    ["a certificate header", () => "-----BEGIN CERTIFICATE-----"],
    ["a commit hash", () => fakeBody(40, "0123456789abcdef")],
  ])("stays quiet about %s", (_label, make) => {
    expect(findSecrets(`value: ${make()}`)).toEqual([]);
  });

  it.each([
    [
      "the access key id AWS uses in its documentation",
      () => `${["AK", "IA"].join("")}IOSFODNN7EXAMPLE`,
    ],
    ["a token made of one repeated character", () => `${["gh", "p"].join("")}_${"x".repeat(36)}`],
    [
      "a key that says it is yours to fill in",
      () => `${["sk", "live"].join("_")}_yourStripeSecretKeyGoesHere`,
    ],
    [
      "a key that says it was redacted",
      () => `${["sk", "ant"].join("-")}-api03-${"REDACTED".repeat(5)}`,
    ],
    ["a key of zeros", () => `${["AI", "za"].join("")}${"0".repeat(35)}`],
  ])("stays quiet about %s", (_label, make) => {
    expect(findSecrets(`key = "${make()}"`)).toEqual([]);
  });

  it("finds each of several keys on one line, and reports a repeated key once", () => {
    const aws = fakeSecret.awsAccessKeyId();
    const stripe = fakeSecret.stripeLiveKey();

    const found = findSecrets(`a=${aws} b=${stripe} c=${aws}`);

    expect(found.map((match) => match.kind)).toEqual(["aws-access-key-id", "stripe-live-key"]);
  });

  it("gets through a very long hostile line quickly", () => {
    // Built to make a careless pattern retry from every position.
    const line = `${"sk-".repeat(60_000)}${"xoxb-1234567-".repeat(20_000)}`;
    const started = performance.now();

    expect(findSecrets(line)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("maskSecret", () => {
  it("shows a short prefix and never more than a quarter of the value", () => {
    expect(maskSecret("abcdefghijklmnopqrstuvwxyz")).toBe("abcdef********");
    expect(maskSecret("abcdefghijkl")).toBe("abc********");
    expect(maskSecret("abc")).toBe("********");
  });
});

describe("secretScan", () => {
  it("reports a key on an added line as a candidate the pipeline accepts", async () => {
    const secret = fakeSecret.stripeLiveKey();
    const repo = await fixture([
      { files: { "src/pay.ts": "export const currency = 'eur';\n" } },
      { files: { "src/pay.ts": `export const currency = 'eur';\nconst key = "${secret}";\n` } },
    ]);

    const candidates = await scan(repo);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      category: "secret/stripe-live-key",
      severity: "blocker",
      confidence: 1,
      location: { path: "src/pay.ts", line: 2 },
    });
    const parsed = Candidate.omit({ id: true, source: true, origin: true }).safeParse(
      candidates[0],
    );
    expect(parsed.success).toBe(true);
    expect(JSON.stringify(candidates)).not.toContain(secret);
    expect(JSON.stringify(candidates)).toContain(`${secret.slice(0, 6)}********`);
  });

  it("says nothing about a key on a line that was removed or left as it was", async () => {
    const kept = fakeSecret.githubToken();
    const removed = fakeSecret.awsAccessKeyId();
    const repo = await fixture([
      { files: { "config.ts": `const a = "${kept}";\nconst b = "${removed}";\nconst c = 1;\n` } },
      { files: { "config.ts": `const a = "${kept}";\nconst c = 2;\n` } },
    ]);

    expect(await scan(repo)).toEqual([]);
  });

  it("reports keys in documentation and configuration files too", async () => {
    const repo = await fixture([
      { files: { "seed.ts": "seed\n" } },
      {
        files: {
          "README.md": `Set the key:\n\n    export KEY=${fakeSecret.anthropicKey()}\n`,
          ".env.production": `SLACK=${fakeSecret.slackToken()}\n`,
          "src/a.ts": "export const a = 1;\n",
        },
      },
    ]);

    const candidates = await scan(repo);

    expect(candidates.map((c) => [c.location.path, c.location.line, c.category])).toEqual([
      [".env.production", 1, "secret/slack-token"],
      ["README.md", 3, "secret/anthropic-api-key"],
    ]);
  });

  it("stops between files when the run is stopped", async () => {
    const repo = await fixture([
      { files: { "seed.ts": "seed\n" } },
      { files: { "a.ts": `k = "${fakeSecret.googleApiKey()}"\n` } },
    ]);
    const [from = "", head = ""] = repo.shas;
    const diff = await computeChangeSet(repo.path, from, head);
    if (!diff.ok) throw new Error(diff.message);
    const controller = new AbortController();
    controller.abort();

    const { candidates } = await secretScan.run({
      runtime: {} as Runtime,
      changeSet: diff.changeSet,
      depth: "standard",
      trace: createTraceWriter({ runId: "run_test", now: () => new Date(0) }),
      signal: controller.signal,
    });

    expect(candidates).toEqual([]);
  });
});

describe("review with the default stages", () => {
  function deterministicReview(events: TraceEvent[] = []) {
    let tick = 0;
    return createReview({
      now: () => new Date(Date.UTC(2026, 11, 8, 10, 0, tick++)),
      newRunId: () => "run_test",
      onEvent: (event) => events.push(event),
    });
  }

  it("turns an added key into one masked blocker, with no stage supplied", async () => {
    const secret = fakeSecret.githubToken();
    const repo = await fixture([
      { files: { "src/client.ts": "export const base = 'https://api.example.test';\n" } },
      {
        files: {
          "src/client.ts": `export const base = 'https://api.example.test';\nconst token = "${secret}";\n`,
        },
      },
    ]);
    const events: TraceEvent[] = [];

    const result = await deterministicReview(events)({
      repoPath: repo.path,
      base: "HEAD~1",
      head: "HEAD",
    });

    expect(result.status).toBe("complete");
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      category: "secret/github-token",
      severity: "blocker",
      verifiedBy: "deterministic-check",
      sources: ["check:secret-scan"],
      location: { path: "src/client.ts", line: 2 },
    });
    expect(result.verdictMarkdown).not.toContain("All clear");
    // Neither the result nor the trace may carry the key itself.
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(events)).not.toContain(secret);
  });

  it("still reports a key when the team has dismissed the whole secret area", async () => {
    const { writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const repo = await fixture([
      { files: { "a.ts": "export const a = 1;\n" } },
      { files: { "a.ts": `export const a = "${fakeSecret.awsAccessKeyId()}";\n` } },
    ]);
    const suppressionFile = join(repo.path, "suppress.json");
    await writeFile(suppressionFile, JSON.stringify({ version: 1, categories: ["secret/*"] }));

    const result = await deterministicReview()({
      repoPath: repo.path,
      base: "HEAD~1",
      head: "HEAD",
      gate: { suppressionFile },
    });

    expect(result.findings).toHaveLength(1);
  });
});
