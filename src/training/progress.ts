import type { Registry } from "../registry/catalogue.js";
import { integer, token } from "../stream/sample.js";
import { planSession } from "../publication/decision.js";
import { Authorities } from "./clearance.js";

export function operatorActivity(registry: Registry, operator: string, course: string, cap: number) {
  token(operator);
  token(course);
  integer(cap, 1, 200, "activity report limit");
  const authority = new Authorities(registry);
  const counts = { reservations: 0, decisions: 0, releases: 0, allowed: 0, rejected: 0 };
  const items = [];
  const programs = registry.byKind("session").filter(row => row.item.course === course);
  const byId = new Map(programs.map(row => [row.item.id, row.item]));
  for (const { item, evidence } of registry.items) {
    if (item.kind !== "booking" && item.kind !== "release" && item.kind !== "review") continue;
    const actor = item.kind === "review" ? item.mentor : item.operator;
    if (actor !== operator) continue;
    const target = byId.get(item.session);
    if (!target) continue;
    if (item.kind === "booking") counts.reservations++;
    if (item.kind === "review") counts.decisions++;
    if (item.kind === "release") counts.releases++;
    const permission = item.lab === target.lab ? authority.check(target, actor, item.at) : null;
    const allowed = permission?.state === "granted";
    counts.allowed += Number(allowed);
    counts.rejected += Number(!allowed);
    if (items.length < cap) {
      items.push({ id: item.id, type: item.kind, session: item.session, at: item.at, allowed,
        reason: permission === null ? "different laboratory" : permission.state === "granted" ? null : permission.reason,
        document: evidence, source: permission?.state === "granted" ? permission.proof.evidence : [] });
    }
  }
  return { operator, course, counts, items, omitted: counts.allowed + counts.rejected - items.length };
}

export function learnerProgress(registry: Registry, learner: string, cutoff: number, maximum: number) {
  token(learner);
  integer(cutoff, 0, 4_102_444_800, "progress cutoff");
  integer(maximum, 1, 200, "learner progress limit");
  const sessions = new Set<string>();
  for (const row of registry.byKind("booking")) {
    if (row.item.person === learner) sessions.add(row.item.session);
  }
  for (const row of registry.byKind("sample")) {
    if (row.item.owner === learner) sessions.add(row.item.session);
  }
  const results = [];
  let usable = 0, held = 0, uninterpreted = 0;
  for (const key of sessions) {
    const status = planSession(registry, key);
    if (!status.found) {
      uninterpreted++;
      continue;
    }
    const attempts = status.bookings.filter(row => row.person === learner);
    const own = status.samples.filter(row => row.owner === learner);
    const published = new Set(status.releases.filter(row => row.state === "ready").flatMap(row => row.usable));
    usable += own.filter(x => x.state === "ready").length;
    held += own.filter(x => x.state === "held").length;
    results.push({ session: key, start: status.start, current: status.start <= cutoff && cutoff < status.stop,
      place: status.lab, course: status.course, seats: attempts.filter(x => x.status === "reserved").reduce((n, x) => n + x.seats, 0),
      samples: own.map(x => ({ ...x, published: published.has(x.id) })), booked: attempts });
  }
  results.sort((a, b) => a.start - b.start || a.session.localeCompare(b.session, "en"));
  return { learner, cutoff, usable, held, uninterpreted, sessions: results.slice(0, maximum),
    omitted: Math.max(0, results.length - maximum) };
}
