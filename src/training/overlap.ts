import { sortEvidence, type Pointer, type Registry } from "../registry/catalogue.js";
import { integer, token } from "../stream/sample.js";
import { planSession } from "../publication/decision.js";

type Scheduled = {
  session: string;
  lab: string;
  course: string;
  equipment: string;
  start: number;
  end: number;
  seats: number;
  references: Pointer[];
};

export function instrumentSchedule(registry: Registry, instrument: string, from: number, until: number, limit: number) {
  token(instrument);
  integer(from, 0, 4_102_444_799, "schedule start");
  integer(until, from + 1, 4_102_444_800, "schedule end");
  integer(limit, 1, 200, "schedule result limit");
  const intervals: Scheduled[] = [];
  for (const event of registry.byKind("session")) {
    const record = event.item;
    if (record.equipment !== instrument || record.stop <= from || record.start >= until) continue;
    const review = planSession(registry, record.id);
    if (!review.found) continue;
    intervals.push({ session: record.id, lab: record.lab, course: record.course, equipment: record.equipment,
      start: Math.max(record.start, from), end: Math.min(record.stop, until),
      seats: review.capacity - review.unreserved, references: event.evidence });
  }
  intervals.sort((a, b) => a.start - b.start || a.end - b.end || a.session.localeCompare(b.session, "en"));
  const endTimes: { at: number; delta: number; seats: number }[] = [];
  const counts = new Map<string, number>();
  for (const slot of intervals) {
    endTimes.push({ at: slot.start, delta: 1, seats: slot.seats }, { at: slot.end, delta: -1, seats: -slot.seats });
    counts.set(slot.lab, (counts.get(slot.lab) ?? 0) + 1);
  }
  endTimes.sort((a, b) => a.at - b.at || a.delta - b.delta);
  let occupied = 0;
  let reserved = 0;
  let peak = 0;
  let peakSeats = 0;
  for (const event of endTimes) {
    occupied += event.delta;
    reserved += event.seats;
    peak = Math.max(peak, occupied);
    peakSeats = Math.max(peakSeats, reserved);
  }
  const sessions = intervals.slice(0, limit);
  return { instrument, from, until, sessions, omitted: intervals.length - sessions.length,
    peakConcurrent: peak, peakReservedSeats: peakSeats, laboratories: Object.fromEntries(Array.from(counts).sort()),
    proof: sortEvidence(sessions.flatMap(row => row.references)) };
}

export function simultaneousReservations(
  registry: Registry,
  instrument: string,
  from: number,
  until: number,
  limit: number,
) {
  token(instrument);
  integer(from, 0, 4_102_444_799, "overlap beginning");
  integer(until, from + 1, 4_102_444_800, "overlap ending");
  integer(limit, 1, 200, "overlap result limit");
  const starts = new Map<number, string[]>();
  const ends = new Map<number, string[]>();
  const details = new Map<string, { lab: string; sessions: number; evidence: Pointer[] }>();
  for (const event of registry.byKind("session")) {
    const record = event.item;
    if (record.equipment !== instrument || record.stop <= from || record.start >= until) continue;
    const report = planSession(registry, record.id);
    if (!report.found || report.capacity === report.unreserved) continue;
    const a = Math.max(record.start, from);
    const b = Math.min(record.stop, until);
    const opened = starts.get(a) ?? [];
    opened.push(record.id);
    starts.set(a, opened);
    const closed = ends.get(b) ?? [];
    closed.push(record.id);
    ends.set(b, closed);
    details.set(record.id, {
      lab: record.lab,
      sessions: report.capacity - report.unreserved,
      evidence: sortEvidence([...event.evidence, ...report.bookings.filter(x => x.status === "reserved").flatMap(x => x.origins)]),
    });
  }
  const timeline = Array.from(new Set([...starts.keys(), ...ends.keys()])).sort((a, b) => a - b);
  const active = new Set<string>();
  const results = [];
  let duration = 0;
  let total = 0;
  let previous = from;
  for (const at of timeline) {
    if (previous < at && active.size > 1) {
      duration += at - previous;
      total++;
      if (results.length < limit) {
        const shared = Array.from(active).sort().map(id => ({ id, ...details.get(id)! }));
        results.push({
          start: previous,
          until: at,
          laboratories: Array.from(new Set(shared.map(slot => slot.lab))).sort(),
          sessions: shared.map(slot => ({ id: slot.id, reserved: slot.sessions })),
          evidence: sortEvidence(shared.flatMap(slot => slot.evidence)),
        });
      }
    }
    for (const ended of ends.get(at) ?? []) active.delete(ended);
    for (const started of starts.get(at) ?? []) active.add(started);
    previous = at;
  }
  return { instrument, from, until, overlappingSeconds: duration, intervals: results, omitted: total - results.length };
}
