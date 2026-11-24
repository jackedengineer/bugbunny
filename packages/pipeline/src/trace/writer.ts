import { TraceEvent, type TraceEventBody } from "@review-qa/shared";

export interface TraceWriter {
  /** Adds the envelope, validates the event and records it. Throws on a malformed event. */
  emit(event: TraceEventBody): void;
  events(): readonly TraceEvent[];
  /** One JSON object per line, ready to write as `trace.jsonl`. */
  toJsonl(): string;
}

export interface TraceWriterOptions {
  runId: string;
  now: () => Date;
  /** Called with each event as it is recorded, for live progress or tests. */
  sink?: (event: TraceEvent) => void;
}

export function createTraceWriter(options: TraceWriterOptions): TraceWriter {
  const recorded: TraceEvent[] = [];

  return {
    emit(event) {
      // Parsed, not trusted: stages from other modules emit through this writer,
      // and a trace that cannot be read back is worse than a loud failure here.
      const parsed = TraceEvent.parse({
        v: 1,
        runId: options.runId,
        seq: recorded.length,
        ts: options.now().toISOString(),
        ...event,
      });
      recorded.push(parsed);
      options.sink?.(parsed);
    },
    events: () => recorded,
    toJsonl: () => recorded.map((event) => `${JSON.stringify(event)}\n`).join(""),
  };
}
