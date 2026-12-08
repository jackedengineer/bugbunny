import { readFile } from "node:fs/promises";
import { z } from "zod";

/**
 * A `fetch` that answers from recordings, so the real SDK can be run in tests
 * with no network. The SDK builds the request, parses the stream and raises
 * its own errors; only the wire is replaced.
 *
 * A request with no recording left is never sent anywhere. It fails, and is
 * counted, so a test that would have reached the network cannot pass quietly.
 */

/** One HTTP exchange: what the API answered. */
export const Recording = z.strictObject({
  /** `live` when captured from the API by the live check; `hand-written` when typed from the documented format. */
  source: z.enum(["live", "hand-written"]),
  note: z.string().min(1),
  response: z.strictObject({
    status: z.number().int(),
    headers: z.record(z.string(), z.string()).default({}),
    /** Server-sent events of a streamed answer, in order. */
    events: z.array(z.record(z.string(), z.unknown())).optional(),
    /** A JSON body, for an error response. */
    body: z.unknown().optional(),
    /** Break the connection after this many events, as a dropped stream would. */
    dropAfterEvents: z.number().int().min(0).optional(),
    /** Never answer; end only when the request is cancelled. */
    hang: z.boolean().optional(),
  }),
});
export type Recording = z.infer<typeof Recording>;

/** Reads one recording from `testing/recordings/`. */
export async function loadRecording(name: string): Promise<Recording> {
  const url = new URL(`./recordings/${name}.json`, import.meta.url);
  return Recording.parse(JSON.parse(await readFile(url, "utf8")));
}

/** What the SDK sent. */
export interface SentRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface ReplayFetch {
  fetch: typeof fetch;
  /** Every request the SDK made, in order. */
  requests: SentRequest[];
  /** How many requests arrived after the recordings ran out. */
  unrecorded(): number;
  /** Throws unless every recording was used and nothing else was asked for. */
  assertExhausted(): void;
}

function sse(events: readonly Record<string, unknown>[]): string {
  return events
    .map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
}

function responseFor(
  recording: Recording,
  signal: AbortSignal | null | undefined,
): Promise<Response> {
  const { response } = recording;

  if (response.hang) {
    return new Promise((_resolve, reject) => {
      const cancelled = () => reject(new DOMException("The operation was aborted.", "AbortError"));
      if (signal?.aborted) cancelled();
      else signal?.addEventListener("abort", cancelled, { once: true });
    });
  }

  if (!response.events) {
    return Promise.resolve(
      new Response(JSON.stringify(response.body ?? {}), {
        status: response.status,
        headers: { "content-type": "application/json", ...response.headers },
      }),
    );
  }

  const headers = { "content-type": "text/event-stream", ...response.headers };
  const { events, dropAfterEvents } = response;
  if (dropAfterEvents === undefined) {
    return Promise.resolve(new Response(sse(events), { status: response.status, headers }));
  }
  // Send the first events, then fail the body the way a lost connection does.
  const sent = new TextEncoder().encode(sse(events.slice(0, dropAfterEvents)));
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(sent);
    },
    pull(controller) {
      controller.error(new TypeError("terminated"));
    },
  });
  return Promise.resolve(new Response(body, { status: response.status, headers }));
}

export function createReplayFetch(recordings: readonly Recording[]): ReplayFetch {
  const requests: SentRequest[] = [];
  let unrecorded = 0;

  const replay: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const text = await request.clone().text();
    const recording = recordings[requests.length];
    requests.push({
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body: text === "" ? null : JSON.parse(text),
    });
    if (!recording) {
      unrecorded++;
      throw new Error(
        `no recording for request ${requests.length}: a test must not reach the network`,
      );
    }
    return responseFor(recording, init?.signal);
  };

  return {
    fetch: replay,
    requests,
    unrecorded: () => unrecorded,
    assertExhausted() {
      if (unrecorded > 0) throw new Error(`${unrecorded} request(s) had no recording`);
      if (requests.length < recordings.length) {
        throw new Error(`only ${requests.length} of ${recordings.length} recordings were used`);
      }
    },
  };
}
