import { createHash } from "node:crypto";
import type { Observation } from "../stream/reader.js";
import type { Document } from "../stream/sample.js";

export type Pointer = { source: string; from: number; to: number };
export type Proven<T extends Document = Document> = { item: T; evidence: Pointer[] };
export type Rejected = Pointer & { reason: string };
export type Contest = { id: string; candidates: Proven[] };

const MAX_RECORDS = 48_000;
const MAX_SOURCES = 24;

function sourceName(text: string) {
  if (!/^[A-Z][A-Z0-9-]{0,31}$/.test(text)) throw new RangeError("invalid source name");
  return text;
}

export function sortEvidence(points: readonly Pointer[]) {
  const unique = new Map<string, Pointer>();
  for (const point of points) {
    unique.set(`${point.source}/${point.from}/${point.to}`, point);
  }
  return Array.from(unique.values()).sort((a, b) => a.source.localeCompare(b.source, "en") || a.from - b.from || a.to - b.to);
}

export function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

function canonical<T extends Document>(records: Proven<T>[]) {
  return records.sort((a, b) => a.item.at - b.item.at || a.item.id.localeCompare(b.item.id, "en")
    || JSON.stringify(a.item).localeCompare(JSON.stringify(b.item), "en"));
}

function choose<T extends Document>(group: Proven<T>) {
  return { item: group.item, evidence: sortEvidence(group.evidence) };
}

export class Catalogue {
  private readonly entries = new Map<string, Map<string, Proven>>();
  private readonly state = new Map<string, { offset: number; closed: boolean }>();
  private readonly gaps: Rejected[] = [];
  private accepted = 0;

  open(source: string) {
    sourceName(source);
    if (this.state.has(source)) throw new RangeError("duplicate source name");
    if (this.state.size >= MAX_SOURCES) throw new RangeError("too many independent sources");
    this.state.set(source, { offset: 0, closed: false });
  }

  write(source: string, input: readonly Observation<Document>[]) {
    const current = this.state.get(source);
    if (!current || current.closed) throw new RangeError("no open source for incoming material");
    let after = current.offset;
    let count = this.accepted;
    for (const row of input) {
      if (row.from !== after || row.from >= row.to || !Number.isSafeInteger(row.to)) {
        throw new RangeError("incoming sample ranges are discontinuous");
      }
      if (row.type === "sample" && ++count > MAX_RECORDS) throw new RangeError("sample catalogue capacity reached");
      after = row.to;
    }
    for (const row of input) {
      const pointer = { source, from: row.from, to: row.to };
      if (row.type === "gap") {
        this.gaps.push({ ...pointer, reason: row.reason });
        continue;
      }
      const key = row.item.id;
      const body = JSON.stringify(row.item);
      const alternatives = this.entries.get(key) ?? new Map<string, Proven>();
      const known = alternatives.get(body);
      if (known) {
        known.evidence.push(pointer);
      } else {
        alternatives.set(body, { item: row.item, evidence: [pointer] });
      }
      this.entries.set(key, alternatives);
    }
    this.accepted = count;
    current.offset = after;
  }

  close(source: string) {
    const current = this.state.get(source);
    if (!current) throw new RangeError("unknown sample source");
    current.closed = true;
  }

  view(time: number) {
    const items: Proven[] = [];
    const contests: Contest[] = [];
    for (const [id, found] of this.entries) {
      const group = canonical(Array.from(found.values()).filter(row => row.item.at <= time).map(choose));
      if (group.length === 1) items.push(group[0]);
      if (group.length > 1) contests.push({ id, candidates: group });
    }
    contests.sort((a, b) => a.id.localeCompare(b.id, "en"));
    const blocked = this.gaps.toSorted((a, b) => a.source.localeCompare(b.source, "en") || a.from - b.from);
    return new Registry(canonical(items), contests, blocked);
  }

  summary() {
    return Array.from(this.state.entries()).sort(([a], [b]) => a.localeCompare(b, "en")).map(([source, stats]) => ({
      source,
      examinedBytes: stats.offset,
      closed: stats.closed,
      diagnostics: this.gaps.filter(gap => gap.source === source).length,
    }));
  }
}

export class Registry {
  private readonly index: Map<string, Proven>;
  constructor(readonly items: Proven[], readonly contests: Contest[], readonly diagnostics: Rejected[]) {
    this.index = new Map(items.map(row => [row.item.id, row]));
  }

  byKind<K extends Document["kind"]>(kind: K) {
    return this.items.filter((row): row is Proven<Extract<Document, { kind: K }>> => row.item.kind === kind);
  }

  find<K extends Document["kind"]>(id: string, kind: K) {
    const row = this.index.get(id);
    return row?.item.kind === kind ? row as Proven<Extract<Document, { kind: K }>> : undefined;
  }

  witness(id: string) {
    const row = this.index.get(id);
    return row?.evidence ?? [];
  }

  conflictsIn(session: string) {
    return this.contests.filter(row => row.candidates.some(({ item }) =>
      (item.kind === "session" && item.id === session) || ("session" in item && item.session === session)));
  }
}
