import { Catalogue } from "../src/registry/catalogue.js";
import { frame, Reader } from "../src/stream/reader.js";
import { parseDocument, type Document } from "../src/stream/sample.js";

export function standard(lab = "WORKSHOP") {
  const session = { kind: "session", lab, id: "PRACTICE", at: 2, course: "JOINT", equipment: "LATHE", start: 200, stop: 700, totalSeats: 5 } as const;
  const permit = { kind: "grant", lab, id: "GRANT-1", at: 9, operator: "GUIDE", course: session.course, start: 13, stop: 840,
    instruments: [session.equipment] } as const;
  const first = { kind: "booking", lab, id: "SEAT-1", at: 30, session: session.id, person: "LIN", reserved: 3, operator: "GUIDE" } as const;
  const sample = { kind: "sample", lab, id: "WOOD-1", at: 360, session: session.id, owner: first.person, material: "DEMO",
    equipment: session.equipment, minutes: 2, label: "合练角度试件 · é 🌱" } as const;
  const review = { kind: "review", lab, id: "REVIEW-1", at: 560, session: session.id, sample: sample.id,
    mentor: "GUIDE", outcome: "confirm" } as const;
  const release = { kind: "release", lab, id: "ORDER-1", at: 700, session: session.id, audience: "CLASSROOM",
    samples: [sample.id], operator: "GUIDE" } as const;
  return { session, permit, first, sample, review, release };
}

export function bytes(documents: readonly unknown[]) {
  return Buffer.concat(documents.map(frame));
}

export function delivered(overrides: Partial<Record<keyof ReturnType<typeof standard>, unknown>> = {}) {
  const fixed = standard();
  const together = { ...fixed, ...overrides };
  return {
    START: bytes([together.session, together.permit, together.first]),
    PROOF: bytes([together.sample, together.review, together.release]),
  };
}

export function fromBuffers(buffers: Record<string, Buffer>, size: number) {
  const catalogue = new Catalogue();
  for (const [label, raw] of Object.entries(buffers)) {
    catalogue.open(label);
    const lines = new Reader(parseDocument);
    for (let offset = 0; offset < raw.length; offset += size) {
      catalogue.write(label, lines.push(raw.subarray(offset, offset + size)));
    }
    catalogue.write(label, lines.finish());
    catalogue.close(label);
  }
  const reader = {
    async slice(label: string, from: number, to: number) {
      return buffers[label]?.subarray(from, to) ?? Buffer.alloc(0);
    },
  };
  return { catalogue, reader };
}

export function sourceWith(rows: Document[]) {
  return { INTAKE: bytes(rows) };
}
