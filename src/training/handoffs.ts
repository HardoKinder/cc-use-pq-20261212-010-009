import { sortEvidence, type Pointer, type Registry } from "../registry/catalogue.js";
import { integer, token } from "../stream/sample.js";
import { Authorities } from "./clearance.js";
import { planSession } from "../publication/decision.js";

export function dutyEvidence(
  registry: Registry,
  session: string,
  operator: string,
  begin: number,
  end: number,
  maximum: number,
) {
  token(session);
  token(operator);
  integer(begin, 0, 4_102_444_799, "authority range start");
  integer(end, begin + 1, 4_102_444_800, "authority range end");
  integer(maximum, 1, 200, "authority result limit");
  const found = registry.find(session, "session");
  if (!found) return { found: false as const, reason: "session unavailable" };
  const record = found.item;
  const authority = new Authorities(registry);
  const relevant = registry.byKind("grant").filter(({ item }) => item.lab === record.lab && item.operator === operator);
  const cuts = new Set([begin, end]);
  for (const { item } of relevant) {
    for (const at of [item.at, item.start, item.stop]) {
      if (at > begin && at < end) cuts.add(at);
    }
  }
  const points = Array.from(cuts).sort((a, b) => a - b);
  const intervals: { from: number; to: number; reference: string | null; reason: string | null; evidence: Pointer[] }[] = [];
  let possible = 0;
  let confirmed = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const first = points[i];
    const next = points[i + 1];
    const current = authority.check(record, operator, first);
    const reference = current.state === "granted" ? current.proof.item.id : null;
    const reason = current.state === "denied" ? current.reason : null;
    possible += next - first;
    if (reference) confirmed += next - first;
    const prior = intervals.at(-1);
    if (prior?.reference === reference && prior.reason === reason) {
      prior.to = next;
      continue;
    }
    intervals.push({ from: first, to: next, reference, reason,
      evidence: current.state === "granted" ? current.proof.evidence : [] });
  }
  return { found: true as const, session, operator, possible, confirmed, intervals: intervals.slice(0, maximum),
    omitted: Math.max(0, intervals.length - maximum) };
}

export function releaseReadiness(registry: Registry, session: string, id: string) {
  token(session);
  token(id);
  const source = registry.find(id, "release");
  if (!source || source.item.session !== session) return { known: false as const, reason: "release not found for this session" };
  const plan = planSession(registry, session);
  if (!plan.found) return { known: false as const, reason: plan.reason };
  const confirmed = plan.releases.find(order => order.release === id);
  if (!confirmed) return { known: false as const, reason: "release identity is unresolved" };
  const selections = new Map(plan.samples.map(row => [row.id, row]));
  const desired = [];
  for (const sample of source.item.samples) {
    const instance = selections.get(sample);
    const alternatives = plan.conflicts.find(conflict => conflict.id === sample)?.candidates ?? [];
    if (!instance) {
      desired.push({ sample, result: alternatives.length ? "contested" : "missing", reasons: [],
        sources: sortEvidence(alternatives.flatMap(row => row.evidence)) });
      continue;
    }
    desired.push({ sample, result: instance.state, reasons: instance.reasons, sources: instance.references });
  }
  return { known: true as const, requested: source.item.samples.length, usable: confirmed.usable.length,
    reasons: confirmed.reasons, proof: confirmed.references, audience: confirmed.audience, desired };
}
