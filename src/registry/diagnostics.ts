import type { Pointer, Registry } from "./catalogue.js";
import { integer, token } from "../stream/sample.js";
import type { OriginalReader } from "../publication/receipt.js";
import { parseDocument } from "../stream/sample.js";
import { Reader } from "../stream/reader.js";

function window(start: number, end: number) {
  integer(start, 0, 12 * 1024 * 1024 - 1, "source window start");
  integer(end, start + 1, 12 * 1024 * 1024, "source window end");
}

export function sourceWindow(registry: Registry, source: string, from: number, to: number, limit: number) {
  token(source);
  window(from, to);
  integer(limit, 1, 200, "material result limit");
  const found = (item: Pointer) => item.source === source && item.to > from && item.from < to;
  const placements = [];
  for (const record of registry.items) {
    for (const point of record.evidence.filter(found)) {
      placements.push({ point, status: "accepted", id: record.item.id, event: record.item.kind, note: null });
    }
  }
  for (const conflict of registry.contests) {
    for (const candidate of conflict.candidates) {
      for (const point of candidate.evidence.filter(found)) {
        placements.push({ point, status: "contested", id: conflict.id, event: candidate.item.kind,
          note: "identity has more than one distinct version" });
      }
    }
  }
  for (const point of registry.diagnostics.filter(found)) {
    const { reason, ...at } = point;
    placements.push({ point: at, status: "gap", id: null, event: null, note: reason });
  }
  placements.sort((a, b) => a.point.from - b.point.from || a.point.to - b.point.to);
  return { source, from, to, reading: placements.slice(0, limit), total: placements.length, omitted: Math.max(0, placements.length - limit) };
}

export async function probeSource(reader: OriginalReader, reference: Pointer, chunkSize: number) {
  token(reference.source);
  window(reference.from, reference.to);
  integer(chunkSize, 1, 65_536, "source probe chunk size");
  if (reference.to - reference.from > 66 * 1024) throw new RangeError("selected material extends beyond one sample");
  const physical = await reader.slice(reference.source, reference.from, reference.to);
  if (physical.length !== reference.to - reference.from) {
    return { found: false as const, reason: "source fragment unavailable", reference };
  }
  const read = new Reader(parseDocument);
  const rows = [];
  for (let at = 0; at < physical.length; at += chunkSize) {
    rows.push(...read.push(physical.subarray(at, at + chunkSize)));
  }
  rows.push(...read.finish());
  if (rows.length === 1 && rows[0].type === "sample") {
    return { found: true as const, reference, document: rows[0].item };
  }
  return { found: false as const, reason: "range does not contain exactly one complete sample", reference,
    observed: rows.map(row => ({ type: row.type, from: row.from + reference.from, to: row.to + reference.from })) };
}

export function diagnosticTotals(registry: Registry, source: string) {
  token(source);
  let bytes = 0;
  let regions = 0;
  const reasons = new Map<string, number>();
  for (const finding of registry.diagnostics) {
    if (finding.source !== source) continue;
    bytes += finding.to - finding.from;
    regions++;
    reasons.set(finding.reason, (reasons.get(finding.reason) ?? 0) + 1);
  }
  return { source, rejectedBytes: bytes, regions,
    reasons: Array.from(reasons).sort(([a], [b]) => a.localeCompare(b, "en")).map(([reason, count]) => ({ reason, count })) };
}
