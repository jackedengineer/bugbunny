/**
 * The live check: the one place this module talks to the real API.
 *
 *   pnpm model:smoke
 *
 * It needs a model key (ANTHROPIC_API_KEY, or a signed-in profile) and spends
 * a few cents at most, under a hard budget. It is never run by a test or by CI.
 *
 * It proves what recordings cannot:
 *   - the adapter's requests are accepted by the API, on every tier;
 *   - the cost bound is never below what a call really used (ADR-0007);
 *   - a second call with the same prefix reads the cache;
 *   - an assistant turn with thinking and a tool call is accepted when sent back;
 *   - an answer constrained to a schema parses.
 * With `--record` it also replaces the hand-written recordings with real ones.
 */
import { writeFile } from "node:fs/promises";
// The check asks the API for its own token count, so it uses the SDK directly.
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { createAnthropicProvider } from "./anthropic/provider.ts";
import { toParams } from "./anthropic/request.ts";
import { inputTokenBound } from "./bound.ts";
import { createBudget } from "./budget.ts";
import { type CallEvent, createModelClient } from "./client.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import { nanoToUsd, PRICES_AS_OF, promptTokens } from "./prices.ts";
import type { ProviderRequest } from "./provider.ts";
import type { Recording } from "./testing/replay-fetch.ts";
import { type Message, type ModelRequest, type ModelResult, TIERS } from "./types.ts";

const BUDGET_USD = 0.5;
const record = process.argv.includes("--record");

// ---------------------------------------------------------------------------
// Recording: a fetch that passes through to the network and keeps the answer.
// Request headers are never kept, so the key cannot reach a recording.
// ---------------------------------------------------------------------------

const captured: Array<{ status: number; events: Record<string, unknown>[] | null; body: unknown }> =
  [];

const recordingFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  const text = await response.clone().text();
  const isStream = (response.headers.get("content-type") ?? "").includes("text/event-stream");
  captured.push({
    status: response.status,
    events: isStream
      ? text
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line.slice(6))))
      : null,
    body: isStream ? null : JSON.parse(text || "null"),
  });
  return response;
};

async function save(name: string, exchange: (typeof captured)[number] | undefined): Promise<void> {
  if (!record || !exchange) return;
  const recording: Recording = {
    source: "live",
    note: `Recorded from the live API by the live check on ${new Date().toISOString().slice(0, 10)}.`,
    response: {
      status: exchange.status,
      headers: {},
      ...(exchange.events ? { events: exchange.events } : { body: exchange.body }),
    },
  };
  const url = new URL(`./testing/recordings/${name}.json`, import.meta.url);
  await writeFile(url, `${JSON.stringify(recording, null, 2)}\n`);
  console.log(`    recorded ${name}.json`);
}

// ---------------------------------------------------------------------------
// The checks.
// ---------------------------------------------------------------------------

const failures: string[] = [];
function check(what: string, passed: boolean, detail = ""): void {
  console.log(`  ${passed ? "ok  " : "FAIL"} ${what}${detail ? ` (${detail})` : ""}`);
  if (!passed) failures.push(what);
}

const events: CallEvent[] = [];
const budget = createBudget({ limitUsd: BUDGET_USD });
const client = createModelClient({
  providers: { anthropic: createAnthropicProvider({ fetch: recordingFetch }) },
  config: DEFAULT_CONFIG,
  budget,
  onCall: (event) => events.push(event),
});

/** A system prompt long enough to be cached (the minimum is 512 tokens on these models). */
const LONG_SYSTEM = `You are a careful code reviewer. Answer briefly.\n\n${Array.from(
  { length: 120 },
  (_, i) =>
    `Rule ${i + 1}: when reviewing, check boundary ${i + 1} of the change before any other.`,
).join("\n")}`;

const user = (text: string): Message => ({ role: "user", content: [{ kind: "text", text }] });

function request(overrides: Partial<ModelRequest>): ModelRequest {
  return {
    stage: "smoke",
    tier: "small",
    system: "You are a careful code reviewer. Answer in one short sentence.",
    messages: [user("Is `for (let i = 0; i < n - 1; i++)` a full loop over n items?")],
    maxOutputTokens: 2_000,
    ...overrides,
  };
}

/** The request as the provider receives it, for computing its bound. */
function sentFor(asked: ModelRequest, output: z.ZodType | null = null): ProviderRequest {
  const tier = DEFAULT_CONFIG.tiers[asked.tier];
  return {
    model: tier.model,
    effort: tier.effort,
    system: asked.system,
    messages: asked.messages,
    tools: asked.tools ?? [],
    output,
    maxOutputTokens: asked.maxOutputTokens,
    cache: asked.cache ?? "prefix",
    signal: undefined,
  };
}

/** Checks that a call's real prompt size stayed under the bound that was reserved for it. */
function checkBound(
  label: string,
  asked: ModelRequest,
  result: ModelResult<unknown>,
  output: z.ZodType | null = null,
): void {
  if (!("usage" in result) || result.usage === null) {
    check(`${label}: has usage to compare`, false, result.kind);
    return;
  }
  const bound = inputTokenBound(sentFor(asked, output));
  const real = promptTokens(result.usage);
  check(
    `${label}: prompt tokens within the bound`,
    real <= bound,
    `${real} real, ${bound} bound, ${(bound / real).toFixed(1)}x`,
  );
  check(
    `${label}: output within its limit`,
    result.usage.outputTokens <= asked.maxOutputTokens,
    `${result.usage.outputTokens} of ${asked.maxOutputTokens}`,
  );
}

console.log(
  `Live check of @bugbunny/model. Prices as of ${PRICES_AS_OF}. Budget $${BUDGET_USD}.\n`,
);

// 1. One plain call on each tier.
console.log("1. A plain call on each tier");
for (const tier of TIERS) {
  const asked = request({ tier });
  const result = await client.call(asked);
  if (result.kind === "failed" && result.reason === "authentication") {
    console.log(`\nNo usable model key: ${result.message}`);
    console.log("Set ANTHROPIC_API_KEY, or sign in with `ant auth login`, and run this again.");
    process.exit(2);
  }
  check(
    `${tier} (${DEFAULT_CONFIG.tiers[tier].model}): completed`,
    result.kind === "completed",
    result.kind === "failed" ? `${result.reason}: ${result.message}` : result.kind,
  );
  checkBound(tier, asked, result);
  if (tier === "mid") await save("text-answer", captured.at(-1));
}

// 2. The bound against the API's own count, for kinds of text that tokenise differently.
console.log("\n2. The bound against the API's own token count");
const samples: Record<string, string> = {
  prose: "The quick brown fox jumps over the lazy dog. ".repeat(40),
  code: "export function sum(xs: number[]): number {\n  return xs.reduce((a, b) => a + b, 0);\n}\n".repeat(
    30,
  ),
  json: JSON.stringify({
    users: Array.from({ length: 40 }, (_, i) => ({ id: i, name: `user-${i}`, tags: ["a", "b"] })),
  }),
  "non-Latin script": "これは日本語の文章です。コードレビューは重要です。".repeat(30),
  emoji: "😀🚀✅❌🔥".repeat(60),
  symbols: "{}[]()<>;:,.!?@#$%^&*-_=+|\\/~`'\"".repeat(40),
  "long identifiers": Array.from(
    { length: 80 },
    (_, i) => `aVeryLongCamelCaseIdentifierNumber${i}_with_snake_case_tail`,
  ).join(" "),
  whitespace: " \n\t".repeat(400),
};
const counter = new Anthropic();
for (const [kind, text] of Object.entries(samples)) {
  for (const tier of ["small", "mid", "top"] as const) {
    const sent = sentFor(request({ tier, system: text, messages: [user(text)] }));
    const translated = toParams(sent);
    if (!translated.ok) throw new Error(translated.problem);
    const { model, system, messages } = translated.params;
    const counted = await counter.messages.countTokens({
      model,
      messages,
      ...(system ? { system } : {}),
    });
    const bound = inputTokenBound(sent);
    check(
      `${kind} on ${model}`,
      counted.input_tokens <= bound,
      `${counted.input_tokens} real, ${bound} bound, ${(bound / counted.input_tokens).toFixed(1)}x`,
    );
  }
}

// 3. Caching: the second call with the same long prefix should read it.
console.log("\n3. The prompt cache");
{
  const asked = request({ tier: "mid", system: LONG_SYSTEM, cache: "prefix" });
  const first = await client.call(asked);
  const second = await client.call({
    ...asked,
    messages: [user("Is `i <= n` off by one for an array of n items?")],
  });
  check("first call completed", first.kind === "completed", first.kind);
  check("second call completed", second.kind === "completed", second.kind);
  if (first.kind === "completed" && second.kind === "completed") {
    check(
      "first call wrote the prefix to the cache",
      first.usage.cacheWriteInputTokens > 0,
      `${first.usage.cacheWriteInputTokens} written`,
    );
    check(
      "second call read the prefix from the cache",
      second.usage.cacheReadInputTokens > 0,
      `${second.usage.cacheReadInputTokens} read`,
    );
    check(
      "the cached call cost less than the first",
      second.usage.costUsd < first.usage.costUsd,
      `$${second.usage.costUsd} after $${first.usage.costUsd}`,
    );
  }
  checkBound("cached call", asked, second);
  await save("cached-call", captured.at(-1));
}

// 4. A tool round trip: the assistant's turn, thinking included, must be accepted when sent back.
console.log("\n4. A tool round trip");
{
  const readFile = {
    name: "read_file",
    description:
      "Read one file from the repository. Always use this before answering about a file.",
    input: z.object({ path: z.string().min(1) }),
  };
  const asked = request({
    tier: "mid",
    system:
      "You review code. Use the read_file tool to read a file before you say anything about it.",
    messages: [user("What does src/billing/charge.ts do? Read it first.")],
    tools: [readFile],
    cache: "conversation",
  });
  const first = await client.call(asked);
  check(
    "the model asked for the tool",
    first.kind === "tool-calls",
    first.kind === "failed" ? `${first.reason}: ${first.message}` : first.kind,
  );
  await save("tool-call", captured.at(-1));
  if (first.kind === "tool-calls") {
    const call = first.calls[0];
    check(
      "the tool input matches its schema",
      readFile.input.safeParse(call?.input).success,
      JSON.stringify(call?.input),
    );
    const opaque = first.message.content.filter((block) => block.kind === "opaque").length;
    console.log(`       the assistant's turn carries ${opaque} opaque block(s)`);
    const followUp: ModelRequest = {
      ...asked,
      messages: [
        ...asked.messages,
        first.message,
        {
          role: "user",
          content: first.calls.map((made) => ({
            kind: "tool-result" as const,
            toolCallId: made.id,
            content:
              "export function chargeAll(invoices) {\n  for (let i = 0; i < invoices.length - 1; i++) charge(invoices[i]);\n}",
            isError: false,
          })),
        },
      ],
    };
    const second = await client.call(followUp);
    check(
      "the API accepted the assistant's turn sent back as it came",
      second.kind === "completed",
      second.kind === "failed" ? `${second.reason}: ${second.message}` : second.kind,
    );
    checkBound("second turn", followUp, second);
  }
}

// 5. Structured output.
console.log("\n5. An answer constrained to a schema");
{
  const Ruling = z.object({
    outcome: z.enum(["confirmed", "refuted"]),
    confidence: z.number().min(0).max(1),
    reason: z.string().min(1),
  });
  const asked = request({
    tier: "top",
    messages: [
      user("Claim: `for (let i = 0; i < n - 1; i++)` skips the last of n items. Rule on it."),
    ],
  });
  const result = await client.call({ ...asked, output: Ruling });
  check(
    "the answer parsed against the schema",
    result.kind === "completed",
    result.kind === "failed" ? `${result.reason}: ${result.message}` : result.kind,
  );
  if (result.kind === "completed") console.log(`       ${JSON.stringify(result.output)}`);
  checkBound("structured call", asked, result, Ruling);
  await save("structured-answer", captured.at(-1));
}

// 6. An answer cut off at its limit.
console.log("\n6. An answer cut off at its limit");
{
  const asked = request({
    tier: "small",
    maxOutputTokens: 16,
    messages: [user("Explain off-by-one errors in three paragraphs.")],
  });
  const result = await client.call(asked);
  check("reported as truncated, not as an answer", result.kind === "truncated", result.kind);
  await save("truncated-answer", captured.at(-1));
}

// 7. A wrong key: the error the API really returns.
console.log("\n7. A key the API does not accept");
{
  const wrong = createModelClient({
    providers: {
      anthropic: createAnthropicProvider({
        apiKey: "not-a-real-key",
        fetch: recordingFetch,
        maxRetries: 0,
      }),
    },
    config: DEFAULT_CONFIG,
    budget,
  });
  const result = await wrong.call(request({}));
  check(
    "reported as an authentication failure",
    result.kind === "failed" && result.reason === "authentication",
    result.kind === "failed" ? result.reason : result.kind,
  );
  await save("error-401", captured.at(-1));
}

// What it cost.
console.log("\nWhat the check spent");
for (const line of client.usage()) {
  console.log(
    `  ${line.tier.padEnd(5)} ${line.model.padEnd(18)} ${String(line.calls).padStart(2)} calls  ${String(line.inputTokens).padStart(6)} in (${line.cachedInputTokens} read, ${line.cacheWriteInputTokens} written)  ${String(line.outputTokens).padStart(5)} out  $${line.costUsd.toFixed(6)}`,
  );
}
console.log(
  `  total $${nanoToUsd(budget.spent()).toFixed(6)} of a $${BUDGET_USD} budget; over the bound by $${nanoToUsd(budget.overrun())}`,
);
check("no call cost more than was reserved for it", budget.overrun() === 0);
console.log(`  outcomes: ${events.map((event) => event.outcome).join(", ")}`);

if (failures.length > 0) {
  console.log(
    `\n${failures.length} check(s) FAILED:\n${failures.map((what) => `  - ${what}`).join("\n")}`,
  );
  process.exitCode = 1;
} else {
  console.log("\nAll checks passed.");
}
