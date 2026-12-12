type Common = { id: string; at: number; lab: string };
export type Session = Common & {
  kind: "session"; course: string; equipment: string; start: number; stop: number; totalSeats: number;
};
export type Grant = Common & {
  kind: "grant"; operator: string; course: string; start: number; stop: number; instruments: string[];
};
export type Booking = Common & {
  kind: "booking"; session: string; person: string; reserved: number; operator: string;
};
export type Sample = Common & {
  kind: "sample"; session: string; owner: string; material: string; equipment: string; minutes: number; label: string;
};
export type Review = Common & {
  kind: "review"; session: string; sample: string; mentor: string; outcome: "confirm" | "return";
};
export type Release = Common & {
  kind: "release"; session: string; audience: string; samples: string[]; operator: string;
};
export type Document = Session | Grant | Booking | Sample | Review | Release;

export function token(value: unknown) {
  if (typeof value !== "string" || !/^[A-Z][A-Z0-9-]{0,31}$/.test(value)) {
    throw new RangeError("invalid sample registry identifier");
  }
  return value;
}

export function integer(value: unknown, low: number, high: number, label: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < low || value > high) {
    throw new RangeError("invalid " + label);
  }
  return value;
}

function instant(value: unknown) {
  return integer(value, 0, 4_102_444_800, "event time");
}

function fields(raw: Record<string, unknown>, keys: string[]) {
  const needed = ["id", "at", "lab", "kind", ...keys];
  if (Object.keys(raw).length !== needed.length || needed.some(name => !Object.hasOwn(raw, name))) {
    throw new RangeError("sample record has different fields");
  }
}

function identifiers(raw: unknown, limit: number) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > limit) {
    throw new RangeError("invalid identifier group size");
  }
  const result = raw.map(token);
  if (new Set(result).size !== result.length) throw new RangeError("duplicate identifier in group");
  return result;
}

export function parseDocument(value: unknown): Document {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RangeError("sample document must be an object");
  }
  const row = value as Record<string, unknown>;
  const base = { id: token(row.id), at: instant(row.at), lab: token(row.lab) };
  switch (row.kind) {
    case "session": {
      fields(row, ["course", "equipment", "start", "stop", "totalSeats"]);
      const start = instant(row.start);
      const stop = integer(row.stop, start + 1, start + 86_400, "session end");
      return { ...base, kind: row.kind, course: token(row.course), equipment: token(row.equipment),
        start, stop, totalSeats: integer(row.totalSeats, 1, 200, "seat count") };
    }
    case "grant": {
      fields(row, ["operator", "course", "start", "stop", "instruments"]);
      const start = instant(row.start);
      return { ...base, kind: row.kind, operator: token(row.operator), course: token(row.course),
        start, stop: integer(row.stop, start + 1, start + 7 * 86_400, "grant end"),
        instruments: identifiers(row.instruments, 40) };
    }
    case "booking":
      fields(row, ["session", "person", "reserved", "operator"]);
      return { ...base, kind: row.kind, session: token(row.session), person: token(row.person),
        reserved: integer(row.reserved, 1, 25, "seat reservation"), operator: token(row.operator) };
    case "sample":
      fields(row, ["session", "owner", "material", "equipment", "minutes", "label"]);
      if (typeof row.label !== "string" || !row.label.trim() || Buffer.byteLength(row.label) > 1000 || /[\p{Cc}]/u.test(row.label)) {
        throw new RangeError("sample label is empty or outside its display limit");
      }
      return { ...base, kind: row.kind, session: token(row.session), owner: token(row.owner), material: token(row.material),
        equipment: token(row.equipment), minutes: integer(row.minutes, 1, 480, "experiment duration"), label: row.label };
    case "review":
      fields(row, ["session", "sample", "mentor", "outcome"]);
      if (row.outcome !== "confirm" && row.outcome !== "return") throw new RangeError("unknown review outcome");
      return { ...base, kind: row.kind, session: token(row.session), sample: token(row.sample),
        mentor: token(row.mentor), outcome: row.outcome };
    case "release":
      fields(row, ["session", "audience", "samples", "operator"]);
      return { ...base, kind: row.kind, session: token(row.session), audience: token(row.audience),
        samples: identifiers(row.samples, 200), operator: token(row.operator) };
    default: throw new RangeError("unknown sample kind");
  }
}
