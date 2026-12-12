import { sortEvidence, type Pointer, type Registry } from "../registry/catalogue.js";
import { integer } from "../stream/sample.js";
import { planSession } from "../publication/decision.js";

type SessionPlan = Extract<ReturnType<typeof planSession>, { found: true }>;
type Decision = { type: "booking" | "sample" | "release"; status: string; reasons: string[]; evidence: Pointer[] };

function oneSide(planned: SessionPlan) {
  return new Map<string, Decision>([
    ...planned.bookings.map(row => [row.booking, { type: "booking", status: row.status,
      reasons: row.reason ? [row.reason] : [], evidence: row.origins }] as const),
    ...planned.samples.map(row => [row.id, { type: "sample", status: row.state,
      reasons: row.reasons, evidence: row.references }] as const),
    ...planned.releases.map(row => [row.release, { type: "release", status: row.state,
      reasons: row.reasons, evidence: row.references }] as const),
  ]);
}

export function compareDecisions(a: Registry, b: Registry, label: string, limit: number) {
  integer(limit, 1, 200, "decision delta limit");
  const earlier = planSession(a, label);
  const later = planSession(b, label);
  const before = earlier.found ? oneSide(earlier) : new Map<string, Decision>();
  const after = later.found ? oneSide(later) : new Map<string, Decision>();
  const states = { appeared: 0, removed: 0, changed: 0, equivalent: 0 };
  const rows = [];
  const ids = Array.from(new Set([...before.keys(), ...after.keys()])).sort();
  for (const id of ids) {
    const first = before.get(id);
    const next = after.get(id);
    const state = !first ? "appeared" : !next ? "removed"
      : first.status !== next.status || JSON.stringify(first.reasons) !== JSON.stringify(next.reasons) ? "changed" : "equivalent";
    states[state]++;
    if (state !== "equivalent" && rows.length < limit) {
      rows.push({ id, state, original: first ?? null, current: next ?? null });
    }
  }
  const omitted = ids.length - states.equivalent - rows.length;
  return { session: label, earlier: earlier.found, later: later.found, states, rows, omitted,
    oldCapacity: earlier.found ? earlier.unreserved : null, currentCapacity: later.found ? later.unreserved : null,
    earlierConflicts: earlier.conflicts.map(item => item.id), laterConflicts: later.conflicts.map(item => item.id) };
}

export function explainRecord(registry: Registry, session: string, identity: string) {
  const plan = planSession(registry, session);
  if (!plan.found) return { known: false as const, diagnostic: plan.reason };
  const found = oneSide(plan).get(identity);
  if (found) return { known: true as const, identity, ...found };
  const conflict = plan.conflicts.find(item => item.id === identity);
  if (!conflict) return { known: false as const, diagnostic: "not present in session" };
  return { known: true as const, identity, type: "competing identity", status: "held",
    reasons: ["multiple distinct documents use the same identity"],
    evidence: sortEvidence(conflict.candidates.flatMap(candidate => candidate.evidence)) };
}
