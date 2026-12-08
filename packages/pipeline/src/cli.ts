#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Severity } from "@bugbunny/shared";
import { z } from "zod";
import { type Review, review } from "./review.ts";

/** Where the command reads and writes, so tests can run it without a process. */
export interface Io {
  stdout(text: string): void;
  stderr(text: string): void;
  /** Relative paths on the command line are resolved against this. */
  cwd: string;
}

const DEFAULT_OUT = ".bugbunny";

const USAGE = `Usage: bugbunny review --repo <path> --base <ref> --head <ref> [options]

Reviews the change between two refs of a local git repository. Prints the
verdict and writes findings.json, verdict.md, report.json and trace.jsonl.

Options:
  --repo <path>          The repository to review
  --base <ref>           What the change is measured against, e.g. main
  --head <ref>           The change to review, e.g. HEAD
  --out <dir>            Where the four files go (default: ${DEFAULT_OUT})
  --fail-on <severity>   Exit 1 at this severity or above: blocker, high,
                         medium or low (default: high)
  --json                 Print the whole result as JSON instead of the verdict
  --suppressions <file>  JSON file of findings and categories dismissed before
  --link-host <host>     A host the verdict may link to; may be repeated
  -h, --help             Show this help

Exit codes:
  0  no finding at or above --fail-on
  1  at least one finding at or above --fail-on
  2  the command was used wrongly, or the review could not run
`;

const EXIT = { ok: 0, findings: 1, error: 2 } as const;

// Lower is worse.
const RANK: Record<Severity, number> = { blocker: 0, high: 1, medium: 2, low: 3 };

const Args = z.object({
  repo: z.string({ error: "--repo is required" }).min(1),
  base: z.string({ error: "--base is required" }).min(1),
  head: z.string({ error: "--head is required" }).min(1),
  out: z.string().min(1).default(DEFAULT_OUT),
  failOn: Severity.default("high"),
  json: z.boolean().default(false),
  suppressions: z.string().min(1).optional(),
  linkHosts: z
    .array(
      z
        .string()
        .regex(/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/, {
          message: "--link-host takes a host name",
        })
        .transform((host) => host.toLowerCase()),
    )
    .default([]),
});

/** Runs the command and returns its exit code. It never throws. */
export async function main(argv: string[], io: Io, reviewFn: Review = review): Promise<number> {
  const usageError = (message: string): number => {
    io.stderr(`bugbunny: ${message}\n\n${USAGE}`);
    return EXIT.error;
  };

  let parsed: ReturnType<typeof readArgs>;
  try {
    parsed = readArgs(argv);
  } catch (error) {
    return usageError(error instanceof Error ? error.message : String(error));
  }
  if (parsed.values.help) {
    io.stdout(USAGE);
    return EXIT.ok;
  }
  const [command, ...extra] = parsed.positionals;
  if (command === undefined) return usageError("no command given");
  if (command !== "review") return usageError(`unknown command: ${command}`);
  if (extra.length > 0) return usageError(`unexpected argument: ${extra[0]}`);

  const args = Args.safeParse({
    repo: parsed.values.repo,
    base: parsed.values.base,
    head: parsed.values.head,
    out: parsed.values.out,
    failOn: parsed.values["fail-on"],
    json: parsed.values.json,
    suppressions: parsed.values.suppressions,
    linkHosts: parsed.values["link-host"],
  });
  if (!args.success) {
    const issue = args.error.issues[0];
    const field = issue?.path[0] === "failOn" ? "--fail-on: " : "";
    return usageError(`${field}${issue?.message ?? "invalid arguments"}`);
  }
  const { data } = args;
  const outDir = resolve(io.cwd, data.out);

  let result: Awaited<ReturnType<Review>>;
  try {
    result = await reviewFn(
      {
        repoPath: resolve(io.cwd, data.repo),
        base: data.base,
        head: data.head,
        outDir,
        ...(data.suppressions
          ? { gate: { suppressionFile: resolve(io.cwd, data.suppressions) } }
          : {}),
      },
      undefined,
      { allowedLinkHosts: data.linkHosts },
    );
  } catch (error) {
    return usageError(error instanceof Error ? error.message : String(error));
  }

  io.stdout(data.json ? `${JSON.stringify(result, null, 2)}\n` : result.verdictMarkdown);
  if (result.status === "failed") return EXIT.error;
  io.stderr(`bugbunny: findings.json, verdict.md, report.json and trace.jsonl are in ${outDir}\n`);

  const failing = result.findings.some((finding) => RANK[finding.severity] <= RANK[data.failOn]);
  return failing ? EXIT.findings : EXIT.ok;
}

function readArgs(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      repo: { type: "string" },
      base: { type: "string" },
      head: { type: "string" },
      out: { type: "string" },
      "fail-on": { type: "string" },
      json: { type: "boolean" },
      suppressions: { type: "string" },
      "link-host": { type: "string", multiple: true },
      help: { type: "boolean", short: "h" },
    },
  });
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  // The exit code is set, not forced, so that everything printed is flushed.
  process.exitCode = await main(process.argv.slice(2), {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    cwd: process.cwd(),
  });
}
