import { sortEvidence, type Pointer, type Registry } from "../registry/catalogue.js";
import { integer, token } from "../stream/sample.js";
import { planSession } from "../publication/decision.js";

type Usage = {
  laboratory: string;
  total: number;
  ready: number;
  held: number;
  minutes: number;
  authors: Set<string>;
  orders: Set<string>;
  references: Pointer[];
};

function fresh(laboratory: string): Usage {
  return { laboratory, total: 0, ready: 0, held: 0, minutes: 0, authors: new Set(), orders: new Set(), references: [] };
}

export function materialSummary(registry: Registry, code: string, cap: number) {
  token(code);
  integer(cap, 1, 200, "material summary limit");
  const affected = new Set(registry.byKind("sample").filter(row => row.item.material === code).map(row => row.item.session));
  const byLaboratory = new Map<string, Usage>();
  const observed: { session: string; lab: string; sample: string; usable: boolean; owner: string; reasons: string[]; orderIds: string[] }[] = [];
  const invalid = [];
  for (const id of Array.from(affected).sort()) {
    const agenda = planSession(registry, id);
    if (!agenda.found) {
      invalid.push({ session: id, reason: agenda.reason });
      continue;
    }
    const aggregate = byLaboratory.get(agenda.lab) ?? fresh(agenda.lab);
    for (const sample of agenda.samples) {
      if (sample.material !== code) continue;
      const usable = sample.state === "ready";
      const orders = agenda.releases.filter(row => row.state === "ready" && row.usable.includes(sample.id));
      aggregate.total++;
      aggregate.ready += Number(usable);
      aggregate.held += Number(!usable);
      aggregate.minutes += sample.minutes;
      aggregate.authors.add(sample.owner);
      aggregate.references.push(...sample.references);
      for (const order of orders) {
        aggregate.orders.add(order.release);
        aggregate.references.push(...order.references);
      }
      observed.push({ session: id, lab: agenda.lab, sample: sample.id, usable,
        owner: sample.owner, reasons: sample.reasons, orderIds: orders.map(row => row.release) });
    }
    byLaboratory.set(agenda.lab, aggregate);
  }
  const tallies = Array.from(byLaboratory.values()).sort((a, b) => a.laboratory.localeCompare(b.laboratory, "en"));
  return {
    material: code,
    totals: tallies.reduce((count, current) => ({
      samples: count.samples + current.total, ready: count.ready + current.ready, held: count.held + current.held,
      minutes: count.minutes + current.minutes,
    }), { samples: 0, ready: 0, held: 0, minutes: 0 }),
    laboratories: tallies.map(row => ({ laboratory: row.laboratory, total: row.total, ready: row.ready, held: row.held,
      minutes: row.minutes, authors: row.authors.size, orders: Array.from(row.orders).sort() })),
    references: sortEvidence(tallies.flatMap(row => row.references)).slice(0, cap),
    rows: observed.slice(0, cap),
    omitted: Math.max(0, observed.length - cap),
    invalid,
  };
}

export function pendingAnalysis(registry: Registry, session: string, limit: number) {
  token(session);
  integer(limit, 1, 200, "pending result limit");
  const agenda = planSession(registry, session);
  if (!agenda.found) return { found: false as const, diagnostic: agenda.reason, contested: agenda.conflicts };
  const held = agenda.samples.filter(row => row.state === "held");
  const causes = new Map<string, { all: number; affected: Set<string>; from: Pointer[] }>();
  for (const row of held) {
    for (const issue of row.reasons) {
      const relevant = causes.get(issue) ?? { all: 0, affected: new Set<string>(), from: [] };
      relevant.all++;
      for (const order of agenda.releases) {
        const request = registry.find(order.release, "release");
        if (request?.item.samples.includes(row.id)) relevant.affected.add(order.release);
      }
      relevant.from.push(...row.references);
      causes.set(issue, relevant);
    }
  }
  const ranked = Array.from(causes).sort(([a, left], [b, right]) => right.all - left.all || a.localeCompare(b, "en"));
  const causesInScope = ranked.slice(0, limit).map(([issue, item]) => ({
    issue, occurrences: item.all, orders: Array.from(item.affected).sort(), references: sortEvidence(item.from).slice(0, limit),
  }));
  return { found: true as const, session, affectedSamples: held.length, causes: causesInScope,
    truncated: ranked.length - causesInScope.length, unreservedSeats: agenda.unreserved };
}
