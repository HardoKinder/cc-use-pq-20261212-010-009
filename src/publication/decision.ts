import { sortEvidence, type Pointer, type Registry } from "../registry/catalogue.js";
import { Authorities } from "../training/clearance.js";
import { reserveSeats } from "../training/seats.js";
import { assessSamples } from "../training/samples.js";

export type Order = {
  release: string;
  audience: string;
  operator: string;
  state: "ready" | "held";
  reasons: string[];
  usable: string[];
  references: Pointer[];
};

export function planSession(registry: Registry, sessionId: string) {
  const registered = registry.find(sessionId, "session");
  if (!registered) {
    return { found: false as const, reason: "session unavailable", session: sessionId, conflicts: registry.conflictsIn(sessionId) };
  }
  const session = registered.item;
  const authorities = new Authorities(registry);
  const seats = reserveSeats(registry, session, authorities);
  const samples = assessSamples(registry, session, seats, authorities);
  const mapped = new Map(samples.map(sample => [sample.id, sample]));
  const conflicts = registry.conflictsIn(sessionId);
  const releases: Order[] = [];
  for (const { item, evidence } of registry.byKind("release")) {
    if (item.session !== sessionId) continue;
    const notes = [];
    if (item.lab !== session.lab) notes.push("release laboratory is different");
    if (item.at < session.start) notes.push("release requested before the work session");
    const permission = authorities.check(session, item.operator, item.at);
    if (permission.state === "denied") notes.push(permission.reason);
    const manifested = item.samples.map(id => mapped.get(id));
    const usable = manifested.filter(row => row?.state === "ready").map(row => row!.id);
    if (usable.length !== item.samples.length) notes.push("one or more samples lack verified clearance");
    if (conflicts.some(conflict => conflict.id === item.id || item.samples.includes(conflict.id))) {
      notes.push("requested material has an unresolved identity conflict");
    }
    const references = sortEvidence([
      ...registered.evidence, ...evidence, ...manifested.flatMap(row => row?.references ?? []),
      ...(permission.state === "granted" ? permission.proof.evidence : []),
    ]);
    releases.push({ release: item.id, audience: item.audience, operator: item.operator, state: notes.length ? "held" : "ready",
      reasons: notes, usable, references });
  }
  return { found: true as const, session: sessionId, course: session.course, lab: session.lab, equipment: session.equipment,
    start: session.start, stop: session.stop, capacity: session.totalSeats, unreserved: seats.remainder,
    bookings: seats.decisions, samples, releases, conflicts };
}

export function publicationTable(registry: Registry, audience: string) {
  const listed = [];
  let waiting = 0;
  for (const { item } of registry.byKind("session")) {
    const publication = planSession(registry, item.id);
    if (!publication.found) continue;
    for (const order of publication.releases) {
      if (order.audience !== audience) continue;
      waiting += Number(order.state === "held");
      listed.push({ session: item.id, order });
    }
  }
  return { audience, ready: listed.length - waiting, waiting, listed };
}
