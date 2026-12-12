import { sortEvidence, type Pointer, type Proven, type Registry } from "../registry/catalogue.js";
import type { Review, Sample, Session } from "../stream/sample.js";
import type { Authorities } from "./clearance.js";
import type { reserveSeats } from "./seats.js";

type Resolution = {
  id: string;
  owner: string;
  label: string;
  material: string;
  state: "ready" | "held";
  reasons: string[];
  examiner: string | null;
  minutes: number;
  references: Pointer[];
};

type Ruling = {
  relevant: Proven<Review>[];
  accepted: Proven<Review> | null;
  documentation: Pointer[];
  reason: string | null;
};

function assessReviews(sample: Sample, reviews: Proven<Review>[], session: Session, authorities: Authorities): Ruling {
  const eligible: { review: Proven<Review>; proof: Pointer[] }[] = [];
  for (const review of reviews) {
    const row = review.item;
    if (row.lab !== session.lab || row.at < sample.at || row.mentor === sample.owner) continue;
    const clearance = authorities.check(session, row.mentor, row.at);
    if (clearance.state === "granted") eligible.push({ review, proof: clearance.proof.evidence });
  }
  const newest = eligible.at(-1);
  if (!newest) return { relevant: reviews, accepted: null, documentation: [], reason: "no qualified independent review" };
  const relevant = eligible.filter(row => row.review.item.at === newest.review.item.at);
  if (new Set(relevant.map(row => row.review.item.outcome)).size !== 1) {
    return { relevant: relevant.map(row => row.review), accepted: null,
      documentation: relevant.flatMap(row => row.proof), reason: "contradictory reviews at the same time" };
  }
  return { relevant: relevant.map(row => row.review), accepted: newest.review, documentation: newest.proof,
    reason: newest.review.item.outcome === "return" ? "review returned the sample" : null };
}

function indexReviews(registry: Registry, session: Session) {
  const indexed = new Map<string, Proven<Review>[]>();
  for (const row of registry.byKind("review")) {
    if (row.item.session !== session.id) continue;
    const current = indexed.get(row.item.sample) ?? [];
    current.push(row);
    indexed.set(row.item.sample, current);
  }
  return indexed;
}

export function assessSamples(registry: Registry, session: Session, seats: ReturnType<typeof reserveSeats>, authorities: Authorities) {
  const bySample = indexReviews(registry, session);
  const reservations = new Map(seats.decisions.filter(row => row.status === "reserved").map(row => [row.person, row]));
  const decisions: Resolution[] = [];
  for (const { item, evidence } of registry.byKind("sample")) {
    if (item.session !== session.id) continue;
    const notes = [];
    if (session.lab !== item.lab) notes.push("sample is from a different laboratory");
    if (!seats.accepted.has(item.owner)) notes.push("sample author has no valid reservation");
    if (session.equipment !== item.equipment) notes.push("instrument does not match session");
    if (item.at < session.start || item.at >= session.stop || item.at + item.minutes * 60 > session.stop) {
      notes.push("sample timing is outside session");
    }
    const ruling = assessReviews(item, bySample.get(item.id) ?? [], session, authorities);
    if (ruling.reason) notes.push(ruling.reason);
    const booked = reservations.get(item.owner);
    const references = sortEvidence([
      ...evidence, ...ruling.documentation,
      ...ruling.relevant.flatMap(candidate => candidate.evidence),
      ...(booked?.origins ?? []),
    ]);
    decisions.push({ id: item.id, owner: item.owner, label: item.label, material: item.material,
      state: notes.length ? "held" : "ready", reasons: notes, examiner: ruling.accepted?.item.mentor ?? null, minutes: item.minutes, references });
  }
  return decisions;
}
