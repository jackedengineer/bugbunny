import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ProviderRequest } from "../provider.ts";
import { jsonSchemaOf } from "../schema.ts";
import { toParams } from "./request.ts";

function request(overrides: Partial<ProviderRequest> = {}): ProviderRequest {
  return {
    model: "claude-sonnet-5-5",
    effort: "medium",
    system: "You review code.",
    messages: [{ role: "user", content: [{ kind: "text", text: "Review src/a.ts" }] }],
    tools: [],
    output: null,
    maxOutputTokens: 2_000,
    cache: "prefix",
    signal: undefined,
    ...overrides,
  };
}

function params(overrides: Partial<ProviderRequest> = {}) {
  const translated = toParams(request(overrides));
  if (!translated.ok) throw new Error(`not translated: ${translated.problem}`);
  return translated.params;
}

function problem(overrides: Partial<ProviderRequest>): string {
  const translated = toParams(request(overrides));
  if (translated.ok) throw new Error("expected the request to be refused");
  return translated.problem;
}

const readFile = {
  name: "read_file",
  description: "Read one file from the repository.",
  input: z.object({
    path: z.string().min(1),
    startLine: z.number().int().min(1).optional(),
  }),
};

describe("the parameters the SDK is given", () => {
  it("carry the model, the output limit, the effort, the system prompt and the conversation", () => {
    expect(params()).toEqual({
      model: "claude-sonnet-5-5",
      max_tokens: 2_000,
      output_config: { effort: "medium" },
      system: [{ type: "text", text: "You review code.", cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: [{ type: "text", text: "Review src/a.ts" }] }],
    });
  });

  it("never carry what current models reject", () => {
    const sent = params({ tools: [readFile], output: z.object({ ok: z.boolean() }) });

    // Sampling parameters, a thinking setting and a forced tool choice are each
    // a 400 on these models. Thinking is left to the model's default, which is on.
    expect(Object.keys(sent).sort()).toEqual([
      "max_tokens",
      "messages",
      "model",
      "output_config",
      "system",
      "tools",
    ]);
    for (const forbidden of ["temperature", "top_p", "top_k", "thinking", "tool_choice"]) {
      expect(sent).not.toHaveProperty(forbidden);
    }
  });

  it("leave the system prompt out when there is none, since an empty block is rejected", () => {
    expect(params({ system: "" })).not.toHaveProperty("system");
  });

  it("are the same, byte for byte, for the same request", () => {
    // The prompt cache matches on bytes, so translation must be deterministic.
    const build = () => JSON.stringify(params({ tools: [readFile], cache: "conversation" }));

    expect(build()).toBe(build());
  });
});

describe("caching", () => {
  it("marks the end of the system prompt for `prefix`, and nothing else", () => {
    const sent = params({ cache: "prefix" });

    expect(sent.system).toEqual([
      { type: "text", text: "You review code.", cache_control: { type: "ephemeral" } },
    ]);
    expect(sent).not.toHaveProperty("cache_control");
  });

  it("adds automatic caching of the growing conversation for `conversation`", () => {
    const sent = params({ cache: "conversation" });

    expect(sent.system).toEqual([
      { type: "text", text: "You review code.", cache_control: { type: "ephemeral" } },
    ]);
    expect(sent.cache_control).toEqual({ type: "ephemeral" });
  });

  it("marks nothing for `off`", () => {
    const sent = params({ cache: "off" });

    expect(sent.system).toEqual([{ type: "text", text: "You review code." }]);
    expect(sent).not.toHaveProperty("cache_control");
    expect(JSON.stringify(sent)).not.toContain("cache_control");
  });
});

describe("tools", () => {
  it("are sent strict, with a schema that forbids extra properties", () => {
    const [tool] = params({ tools: [readFile] }).tools ?? [];

    expect(tool).toMatchObject({
      name: "read_file",
      description: "Read one file from the repository.",
      strict: true,
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["path"],
      },
    });
  });

  it("have the constraints a strict schema cannot hold moved into the description, not dropped", () => {
    const [tool] = params({ tools: [readFile] }).tools ?? [];
    const sent = JSON.stringify(tool);

    // minLength and minimum are not allowed in a strict schema; the SDK's own
    // transform tells the model about them in words instead.
    expect(sent).not.toContain('"minLength"');
    expect(sent).not.toContain('"minimum"');
    expect(sent).toContain("minLength: 1");
    expect(sent).not.toContain("$schema");
  });

  it("keep the order they were given in, which the cache depends on", () => {
    const grep = { name: "grep", description: "Search.", input: z.object({ pattern: z.string() }) };

    const names = (params({ tools: [readFile, grep] }).tools ?? []).map((tool) =>
      "name" in tool ? tool.name : "",
    );

    expect(names).toEqual(["read_file", "grep"]);
  });

  it("are refused when a tool's input is not an object", () => {
    const bad = { name: "echo", description: "Echo.", input: z.string() };

    expect(problem({ tools: [bad] })).toMatch(/echo.*object/);
  });

  it("send no more schema than the cost bound allowed for", () => {
    // The bound counts the plain JSON schema twice (bound.ts). What is sent
    // after the SDK's transform must fit inside that.
    const output = z.object({
      outcome: z.enum(["confirmed", "refuted"]),
      confidence: z.number().min(0).max(1),
      evidence: z
        .array(z.object({ path: z.string().min(1), line: z.number().int().min(1) }))
        .max(5),
    });
    const sent = params({ tools: [readFile], output });
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
    const [tool] = sent.tools ?? [];

    expect(bytes(tool && "input_schema" in tool ? tool.input_schema : null)).toBeLessThanOrEqual(
      2 * bytes(jsonSchemaOf(readFile.input)),
    );
    expect(bytes(sent.output_config?.format)).toBeLessThanOrEqual(2 * bytes(jsonSchemaOf(output)));
  });
});

describe("an answer constrained to a schema", () => {
  it("is asked for as a JSON schema format, beside the effort", () => {
    const output = z.object({ outcome: z.enum(["confirmed", "refuted"]) });

    expect(params({ output }).output_config).toEqual({
      effort: "medium",
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: { outcome: { enum: ["confirmed", "refuted"] } },
          required: ["outcome"],
          additionalProperties: false,
        },
      },
    });
  });
});

describe("the conversation", () => {
  it("translates text, tool calls and tool results", () => {
    const sent = params({
      messages: [
        { role: "user", content: [{ kind: "text", text: "Review src/a.ts" }] },
        {
          role: "assistant",
          content: [
            { kind: "text", text: "I will read it." },
            { kind: "tool-call", id: "toolu_1", name: "read_file", input: { path: "src/a.ts" } },
          ],
        },
        {
          role: "user",
          content: [
            {
              kind: "tool-result",
              toolCallId: "toolu_1",
              content: "export const a = 1;",
              isError: false,
            },
            { kind: "tool-result", toolCallId: "toolu_2", content: "no such file", isError: true },
          ],
        },
      ],
    });

    expect(sent.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Review src/a.ts" }] },
      {
        role: "assistant",
        content: [
          { type: "text", text: "I will read it." },
          { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "src/a.ts" } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_1", content: "export const a = 1;" },
          { type: "tool_result", tool_use_id: "toolu_2", content: "no such file", is_error: true },
        ],
      },
    ]);
  });

  it("sends a block only this provider understands back exactly as it came", () => {
    const thinking = { type: "thinking", thinking: "", signature: "EqQBCkYIBxgCKkB-opaque" };
    const sent = params({
      messages: [
        { role: "user", content: [{ kind: "text", text: "Review" }] },
        {
          role: "assistant",
          content: [
            { kind: "opaque", provider: "anthropic", data: thinking },
            { kind: "tool-call", id: "toolu_1", name: "read_file", input: { path: "a.ts" } },
          ],
        },
        {
          role: "user",
          content: [{ kind: "tool-result", toolCallId: "toolu_1", content: "x", isError: false }],
        },
      ],
    });

    const [, assistant] = sent.messages;
    const [first] = Array.isArray(assistant?.content) ? assistant.content : [];
    // The very same object, not a copy with its fields picked over.
    expect(first).toBe(thinking);
  });

  it.each([
    [
      "a block that belongs to another provider",
      [
        { role: "user" as const, content: [{ kind: "text" as const, text: "x" }] },
        {
          role: "assistant" as const,
          content: [{ kind: "opaque" as const, provider: "other", data: { type: "reasoning" } }],
        },
        { role: "user" as const, content: [{ kind: "text" as const, text: "y" }] },
      ],
      /another provider/,
    ],
    [
      "an opaque block that is not a block at all",
      [
        { role: "user" as const, content: [{ kind: "text" as const, text: "x" }] },
        {
          role: "assistant" as const,
          content: [{ kind: "opaque" as const, provider: "anthropic", data: "thinking" }],
        },
        { role: "user" as const, content: [{ kind: "text" as const, text: "y" }] },
      ],
      /not a block/,
    ],
    [
      "a conversation that ends with the assistant, which would be a prefill",
      [
        { role: "user" as const, content: [{ kind: "text" as const, text: "x" }] },
        { role: "assistant" as const, content: [{ kind: "text" as const, text: "{" }] },
      ],
      /end with a user turn/,
    ],
    ["an empty conversation", [], /end with a user turn/],
  ])("refuses %s", (_label, messages, expected) => {
    expect(problem({ messages })).toMatch(expected);
  });
});
