import { sortEvidence, type Pointer, type Registry } from "../registry/catalogue.js";
import type { Session } from "../stream/sample.js";
import type { Authorities } from "./clearance.js";

type Decision = {
  booking: string;
  person: string;
  status: "reserved" | "deferred";
  seats: number;
  reason: string | null;
  origins: Pointer[];
};

export function reserveSeats(registry: Registry, session: Session, authorities: Authorities) {
  const accepted = new Set<string>();
  const rejected = new Map<string, string>();
  let remainder = session.totalSeats;
  const decisions: Decision[] = [];
  for (const { item, evidence } of registry.byKind("booking")) {
    if (item.session !== session.id) continue;
    const reason = item.lab !== session.lab ? "different laboratory"
      : item.at >= session.start ? "reservation after session starts"
      : accepted.has(item.person) ? "person already has a reservation" : null;
    if (reason) {
      decisions.push({ booking: item.id, person: item.person, status: "deferred", seats: item.reserved, reason, origins: evidence });
      rejected.set(item.person, reason);
      continue;
    }
    const permission = authorities.check(session, item.operator, item.at);
    if (permission.state === "denied" || item.reserved > remainder) {
      const message = permission.state === "denied" ? permission.reason : "session capacity exhausted";
      decisions.push({ booking: item.id, person: item.person, status: "deferred", seats: item.reserved, reason: message, origins: evidence });
      rejected.set(item.person, message);
      continue;
    }
    accepted.add(item.person);
    rejected.delete(item.person);
    remainder -= item.reserved;
    decisions.push({ booking: item.id, person: item.person, status: "reserved", seats: item.reserved,
      reason: null, origins: sortEvidence([...evidence, ...permission.proof.evidence]) });
  }
  return { remainder, decisions, accepted, rejected };
}
