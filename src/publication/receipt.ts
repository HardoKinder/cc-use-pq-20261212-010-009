import { digest, sortEvidence, type Pointer, type Registry } from "../registry/catalogue.js";
import { integer, token } from "../stream/sample.js";
import { MAX_SOURCE } from "../stream/reader.js";
import { planSession } from "./decision.js";

type Citation = Pointer & { content: string };
type ReceiptData = {
  schema: "LAB-RELEASE-1";
  session: string;
  audience: string;
  order: string;
  cutoff: number;
  samples: string[];
  proof: Citation[];
};
export type Receipt = ReceiptData & { digest: string };

export interface OriginalReader {
  slice(source: string, from: number, to: number): Promise<Buffer>;
}

const CAP = 2 * 1024 * 1024;
const MAX_REFERENCES = 4096;
const MAX_AT = 4_102_444_800;

function fingerprint(raw: Buffer) {
  return digest(raw.toString("base64"));
}

function dict(value: unknown, fields: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RangeError("invalid receipt object");
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== fields.length || fields.some(key => !Object.hasOwn(row, key))) {
    throw new RangeError("incorrect receipt fields");
  }
  return row;
}

function hex(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new RangeError("invalid receipt hash");
  return value;
}

function data(value: unknown): Receipt {
  const row = dict(value, ["schema", "session", "audience", "order", "cutoff", "samples", "proof", "digest"]);
  if (row.schema !== "LAB-RELEASE-1") throw new RangeError("unsupported receipt version");
  if (!Array.isArray(row.samples) || row.samples.length < 1 || row.samples.length > 200) {
    throw new RangeError("invalid published sample ids");
  }
  const samples = row.samples.map(token);
  if (new Set(samples).size !== samples.length) throw new RangeError("duplicated published sample ids");
  if (!Array.isArray(row.proof) || row.proof.length < 1 || row.proof.length > MAX_REFERENCES) {
    throw new RangeError("invalid publication references");
  }
  let required = 0;
  const proof: Citation[] = row.proof.map(value => {
    const cited = dict(value, ["source", "from", "to", "content"]);
    const from = integer(cited.from, 0, MAX_SOURCE - 1, "source start");
    const to = integer(cited.to, from + 1, MAX_SOURCE, "source end");
    required += to - from;
    return { source: token(cited.source), from, to, content: hex(cited.content) };
  });
  const ordered = sortEvidence(proof);
  if (required > CAP || ordered.length !== proof.length || !proof.every((x, i) => ordered[i] === x)) {
    throw new RangeError("publication references are outside the canonical allowance");
  }
  const canonical = { schema: row.schema, session: token(row.session), audience: token(row.audience),
    order: token(row.order), cutoff: integer(row.cutoff, 0, MAX_AT, "cutoff"), samples, proof } as const;
  if (digest(JSON.stringify(canonical)) !== row.digest) throw new RangeError("publication digest changed");
  return { ...canonical, digest: hex(row.digest) };
}

export async function seal(registry: Registry, reader: OriginalReader, session: string, order: string, cutoff: number) {
  token(session);
  token(order);
  integer(cutoff, 0, MAX_AT, "cutoff");
  const plan = planSession(registry, session);
  if (!plan.found) return { ok: false as const, reason: plan.reason };
  const decided = plan.releases.find(row => row.release === order);
  if (!decided || decided.state !== "ready") return { ok: false as const, reason: "publication has not been cleared" };
  const needed = decided.references.reduce((total, point) => total + point.to - point.from, 0);
  if (needed > CAP || decided.references.length > MAX_REFERENCES) {
    return { ok: false as const, reason: "publication proof allowance reached", needed };
  }
  const proof: Citation[] = [];
  for (const ref of decided.references) {
    const bytes = await reader.slice(ref.source, ref.from, ref.to);
    if (bytes.length !== ref.to - ref.from) throw new RangeError("original source is truncated");
    proof.push({ ...ref, content: fingerprint(bytes) });
  }
  const body: ReceiptData = { schema: "LAB-RELEASE-1", session, audience: decided.audience, order, cutoff,
    samples: decided.usable, proof };
  return { ok: true as const, receipt: { ...body, digest: digest(JSON.stringify(body)) } };
}

export async function checkReceipt(
  raw: unknown,
  readView: (cutoff: number) => Registry,
  reader: OriginalReader,
) {
  let saved;
  try {
    saved = data(raw);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return { ok: false as const, reason: error.message };
  }
  for (const { source, from, to, content } of saved.proof) {
    const physical = await reader.slice(source, from, to);
    if (physical.length !== to - from || fingerprint(physical) !== content) {
      return { ok: false as const, reason: "physical original changed", source, from, to };
    }
  }
  const current = await seal(readView(saved.cutoff), reader, saved.session, saved.order, saved.cutoff);
  if (!current.ok || current.receipt.digest !== saved.digest) {
    return { ok: false as const, reason: "publication decision differs at saved cutoff" };
  }
  return { ok: true as const, session: saved.session, order: saved.order, audience: saved.audience, samples: saved.samples };
}
