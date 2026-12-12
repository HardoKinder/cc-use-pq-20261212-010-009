import { digest, type Pointer, type Registry } from "../registry/catalogue.js";
import { integer, token } from "../stream/sample.js";
import type { OriginalReader } from "./receipt.js";
import { checkReceipt, seal } from "./receipt.js";

const MAX_PACKET = 6 * 1024 * 1024;

type Piece = Pointer & { binary: string };

function key(item: Pointer) {
  return `${item.source}/${item.from}/${item.to}`;
}

export async function prepareOrders(
  registry: Registry,
  reader: OriginalReader,
  requests: { session: string; order: string; audience: string }[],
  cutoff: number,
  budget: number,
) {
  integer(budget, 1, MAX_PACKET, "sample transport allowance");
  if (!requests.length || requests.length > 100) throw new RangeError("invalid publication order count");
  const issued = new Set<string>();
  const bins = new Map<string, { pieces: Map<string, Piece>; receipts: unknown[] }>();
  const decisions: { session: string; order: string; audience: string; status: "packed" | "held"; bytes: number; reason: string | null }[] = [];
  let consumed = 0;
  for (const request of requests) {
    const { session, order, audience } = request;
    token(session);
    token(order);
    token(audience);
    if (issued.has(order)) throw new RangeError("publication order repeated");
    issued.add(order);
    const receipt = await seal(registry, reader, session, order, cutoff);
    if (!receipt.ok || receipt.receipt.audience !== audience) {
      decisions.push({ ...request, status: "held", bytes: 0, reason: receipt.ok ? "publication belongs to a different audience" : receipt.reason });
      continue;
    }
    const group = bins.get(audience) ?? { pieces: new Map<string, Piece>(), receipts: [] };
    const added = receipt.receipt.proof.filter(ref => !group.pieces.has(key(ref)));
    const size = added.reduce((sum, point) => sum + point.to - point.from, 0);
    if (consumed + size > budget) {
      decisions.push({ ...request, status: "held", bytes: 0, reason: "publication proof exceeds remaining transport bytes" });
      continue;
    }
    const unique: Piece[] = [];
    for (const point of added) {
      const physical = await reader.slice(point.source, point.from, point.to);
      const binary = physical.toString("base64");
      if (physical.length !== point.to - point.from || digest(binary) !== point.content) {
        throw new RangeError("physical original changed while packing the release");
      }
      unique.push({ source: point.source, from: point.from, to: point.to, binary });
    }
    for (const part of unique) group.pieces.set(key(part), part);
    group.receipts.push(receipt.receipt);
    bins.set(audience, group);
    consumed += size;
    decisions.push({ ...request, status: "packed", bytes: size, reason: null });
  }
  return {
    budget,
    consumed,
    remaining: budget - consumed,
    decisions,
    groups: Array.from(bins, ([audience, group]) => ({
      audience,
      receipts: group.receipts,
      pieces: Array.from(group.pieces.values()).sort((a, b) => a.source.localeCompare(b.source, "en") || a.from - b.from),
    })),
  };
}

export async function verifyTransport(
  value: ReturnType<typeof prepareOrders> extends Promise<infer Result> ? Result : never,
  readView: (at: number) => Registry,
) {
  const seen = new Set<string>();
  const orders = [];
  let actual = 0;
  for (const group of value.groups) {
    if (seen.has(group.audience)) throw new RangeError("duplicate transport audience");
    seen.add(group.audience);
    const pieces = new Map<string, Buffer>();
    for (const piece of group.pieces) {
      if (pieces.has(key(piece))) throw new RangeError("duplicate material in transport");
      const material = Buffer.from(piece.binary, "base64");
      if (material.length !== piece.to - piece.from || material.toString("base64") !== piece.binary) {
        throw new RangeError("material ranges do not match transport");
      }
      pieces.set(key(piece), material);
      actual += material.length;
      if (actual > value.budget || actual > MAX_PACKET) throw new RangeError("transport evidence outside declared budget");
    }
    const reader: OriginalReader = {
      async slice(source, from, to) {
        return pieces.get(key({ source, from, to })) ?? Buffer.alloc(0);
      },
    };
    for (const receipt of group.receipts) {
      const checked = await checkReceipt(receipt, readView, reader);
      orders.push({ audience: group.audience,
        result: checked.ok && checked.audience !== group.audience
          ? { ok: false as const, reason: "transport destination differs" } : checked });
    }
  }
  return { ok: orders.length > 0 && orders.every(row => row.result.ok) && actual === value.consumed,
    actual, declared: value.consumed, orders };
}
