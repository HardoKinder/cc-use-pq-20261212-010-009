import type { Readable } from "node:stream";

const SYNC = 0x1e;
const NEWLINE = 0x0a;
const SPACE = 0x20;
const firstDigit = 0x30;
const lastDigit = 0x39;
const version = 0x31;
const MAX_HEADER = 15;
const MAX_FRAME = 64 * 1024;
export const MAX_SOURCE = 12 * 1024 * 1024;

export type Observation<T> =
  | { type: "sample"; from: number; to: number; item: T }
  | { type: "gap"; from: number; to: number; reason: string };

type Phase =
  | { step: "sync" }
  | { step: "prefix"; start: number; length: number; value: number; digits: number }
  | { step: "payload"; start: number; data: Uint8Array; used: number }
  | { step: "tail"; start: number; data: Uint8Array };

export class Reader<T> {
  private phase: Phase = { step: "sync" };
  private position = 0;
  private noise: number | null = null;
  private ended = false;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });

  constructor(private readonly parse: (raw: unknown) => T) {}

  private gap(output: Observation<T>[], from: number, to: number, reason: string) {
    if (from < to) output.push({ type: "gap", from, to, reason });
  }

  private synchronize(byte: number, output: Observation<T>[]) {
    if (byte === SYNC) {
      if (this.noise !== null) {
        this.gap(output, this.noise, this.position, "unframed material");
      }
      this.noise = null;
      this.phase = { step: "prefix", start: this.position, length: 0, value: 0, digits: 0 };
    } else if (this.noise === null) {
      this.noise = this.position;
    }
  }

  private abandon(output: Observation<T>[], from: number, byte: number, reason: string) {
    this.gap(output, from, byte === SYNC ? this.position : this.position + 1, reason);
    this.phase = { step: "sync" };
    if (byte === SYNC) this.synchronize(byte, output);
  }

  private prefix(state: Extract<Phase, { step: "prefix" }>, byte: number, output: Observation<T>[]) {
    const { start, length } = state;
    state.length++;
    if (length === 0 && byte === version || length === 1 && byte === SPACE) return;
    if (length < 2 || length >= MAX_HEADER) {
      this.abandon(output, start, byte, "header version or width invalid");
      return;
    }
    if (byte === NEWLINE && state.digits && state.value) {
      this.phase = { step: "payload", start, data: new Uint8Array(state.value), used: 0 };
      return;
    }
    if (byte < firstDigit || byte > lastDigit || !state.digits && byte === firstDigit) {
      this.abandon(output, start, byte, "body length is missing or noncanonical");
      return;
    }
    state.value = state.value * 10 + byte - firstDigit;
    state.digits++;
    if (state.value > MAX_FRAME) this.abandon(output, start, byte, "frame exceeds body limit");
  }

  private tail(state: Extract<Phase, { step: "tail" }>, byte: number, output: Observation<T>[]) {
    if (byte !== NEWLINE) {
      this.abandon(output, state.start, byte, "body terminator is missing");
      return;
    }
    try {
      const parsed: unknown = JSON.parse(this.decoder.decode(state.data));
      output.push({ type: "sample", from: state.start, to: this.position + 1, item: this.parse(parsed) });
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError)) throw error;
      this.gap(output, state.start, this.position + 1, "body cannot be read as a sample");
    }
    this.phase = { step: "sync" };
  }

  push(chunk: Uint8Array): Observation<T>[] {
    if (this.ended) throw new RangeError("source already closed");
    if (this.position + chunk.byteLength > MAX_SOURCE) throw new RangeError("sample source byte allowance exceeded");
    const output: Observation<T>[] = [];
    for (const byte of chunk) {
      switch (this.phase.step) {
        case "sync": this.synchronize(byte, output); break;
        case "prefix": this.prefix(this.phase, byte, output); break;
        case "payload": {
          const state = this.phase;
          state.data[state.used++] = byte;
          if (state.used === state.data.length) {
            this.phase = { step: "tail", start: state.start, data: state.data };
          }
          break;
        }
        case "tail": this.tail(this.phase, byte, output); break;
      }
      this.position++;
    }
    return output;
  }

  finish(): Observation<T>[] {
    if (this.ended) return [];
    this.ended = true;
    const output: Observation<T>[] = [];
    if (this.phase.step !== "sync") {
      this.gap(output, this.phase.start, this.position, "source ended during a frame");
    } else if (this.noise !== null) {
      this.gap(output, this.noise, this.position, "unframed material");
    }
    return output;
  }
}

export async function* readFrames<T>(stream: Readable, parse: (raw: unknown) => T) {
  const reader = new Reader(parse);
  for await (const chunk of stream) {
    if (!(chunk instanceof Uint8Array)) throw new TypeError("sample source must provide bytes");
    yield* reader.push(chunk);
  }
  yield* reader.finish();
}

export function frame(body: unknown) {
  const data = Buffer.from(JSON.stringify(body));
  if (!data.length || data.length > MAX_FRAME) throw new RangeError("frame body size not supported");
  return Buffer.concat([Buffer.from(`${String.fromCharCode(SYNC)}1 ${data.length}\n`), data, Buffer.from("\n")]);
}
