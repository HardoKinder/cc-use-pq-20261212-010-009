import assert from "node:assert/strict";
import { test } from "node:test";
import { bytes, delivered, fromBuffers, standard } from "../examples/laboratory.js";
import { planSession, publicationTable } from "../src/publication/decision.js";
import { releaseAudit } from "../src/publication/audits.js";
import { Authorities } from "../src/training/clearance.js";
import { compareDecisions, explainRecord } from "../src/training/conflicts.js";
import { dutyEvidence, releaseReadiness } from "../src/training/handoffs.js";
import { materialSummary, pendingAnalysis } from "../src/training/materials.js";
import { instrumentSchedule, simultaneousReservations } from "../src/training/overlap.js";
import { learnerProgress, operatorActivity } from "../src/training/progress.js";

const name = "PRACTICE";

function view(extra: unknown[] = [], cutoff = 800) {
  const input = delivered();
  return fromBuffers({ ...input, EXTRA: bytes(extra) }, 19).catalogue.view(cutoff);
}

function plan(registry: ReturnType<typeof view>) {
  const result = planSession(registry, name);
  if (!result.found) throw new Error(result.reason);
  return result;
}

test("scoped clearance distinguishes missing, future and expired authorization", () => {
  const { session } = standard();
  const authority = new Authorities(view());
  assert.deepEqual(authority.check(session, "UNKNOWN", 20), { state: "denied", reason: "no grant" });
  assert.deepEqual(authority.check({ ...session, equipment: "OTHER" }, "GUIDE", 20), { state: "denied", reason: "wrong scope" });
  assert.deepEqual(authority.check(session, "GUIDE", 10), { state: "denied", reason: "not yet granted" });
  assert.deepEqual(authority.check(session, "GUIDE", 840), { state: "denied", reason: "expired" });
  const allowed = authority.check(session, "GUIDE", 839);
  assert.equal(allowed.state, "granted");
  if (allowed.state !== "granted") throw new Error("valid grant unavailable");
  assert.equal(allowed.proof.item.id, "GRANT-1");
  assert.equal(allowed.proof.evidence[0].source, "START");
});

test("most recent active scope is selected by validity, independently of input order", () => {
  const { session, permit } = standard();
  const review = view([
    { ...permit, id: "NEW-WRONG", at: 55, start: 60, instruments: ["OTHER"] },
    { ...permit, id: "NEW-LATHE", at: 49, start: 61 },
    { ...permit, id: "FUTURE", at: 65, start: 130 },
  ]);
  const choice = new Authorities(review).check(session, "GUIDE", 70);
  assert.equal(choice.state, "granted");
  if (choice.state !== "granted") throw new Error("valid scope missing");
  assert.equal(choice.proof.item.id, "NEW-LATHE");
  assert.equal(choice.proof.evidence[0].source, "EXTRA");
});

test("released seats are never invented from expired or duplicated reservations", () => {
  const { first } = standard();
  const now = plan(view([
    { ...first, id: "EXCESS", person: "DONG", at: 40, reserved: 3 },
    { ...first, id: "ACCEPT", person: "SUN", at: 50, reserved: 2 },
    { ...first, id: "SAME-PERSON", at: 60, reserved: 1 },
    { ...first, id: "AT-START", person: "ZHI", at: 200, reserved: 1 },
    { ...first, id: "WRONG-LAB", lab: "OTHER", person: "FAN", at: 20 },
  ]));
  assert.equal(now.unreserved, 0);
  assert.deepEqual(now.bookings.map(x => [x.booking, x.reason]), [
    ["WRONG-LAB", "different laboratory"],
    ["SEAT-1", null],
    ["EXCESS", "session capacity exhausted"],
    ["ACCEPT", null],
    ["SAME-PERSON", "person already has a reservation"],
    ["AT-START", "reservation after session starts"],
  ]);
  assert.ok(now.bookings.find(row => row.booking === "ACCEPT")!.origins.some(x => x.source === "START"));
});

test("a later independent return holds a publication and changes the recipient summary", () => {
  const { review } = standard();
  const input = view([{ ...review, id: "RETURN-NOW", at: 600, outcome: "return" }]);
  const earlier = publicationTable(view([], 800), "CLASSROOM");
  const later = publicationTable(input, "CLASSROOM");
  assert.equal(earlier.ready, 1);
  assert.equal(later.ready, 0);
  assert.equal(later.waiting, 1);
  assert.deepEqual(later.listed[0].order.reasons, ["one or more samples lack verified clearance"]);
  assert.equal(plan(input).samples[0].examiner, "GUIDE");
  assert.deepEqual(plan(input).samples[0].reasons, ["review returned the sample"]);
});

test("the same-time independent review conflict is not settled by alphabetical order", () => {
  const { review, permit } = standard();
  const row = plan(view([
    { ...permit, id: "GUEST-OK", operator: "GUEST" },
    { ...review, id: "ALSO-AT", mentor: "GUEST", outcome: "return" },
  ])).samples[0];
  assert.equal(row.state, "held");
  assert.equal(row.examiner, null);
  assert.deepEqual(row.reasons, ["contradictory reviews at the same time"]);
  assert.ok(row.references.some(x => x.source === "PROOF"));
  assert.ok(row.references.some(x => x.source === "EXTRA"));
});

test("missing or out-of-window samples remain in the reasons and never enter a release", () => {
  const { sample } = standard();
  const sources = delivered({ sample: { ...sample, minutes: 9, equipment: "PRESS", owner: "NO-BOOKING" } });
  const state = plan(fromBuffers(sources, 5).catalogue.view(800));
  assert.deepEqual(state.samples[0].reasons, [
    "sample author has no valid reservation", "instrument does not match session", "sample timing is outside session",
  ]);
  assert.deepEqual(state.releases[0].usable, []);
  assert.equal(state.releases[0].state, "held");
});

test("proof diagnosis distinguishes quarantined identities and a record outside the session", () => {
  const { sample } = standard();
  const archive = view([{ ...sample, label: "actual duplicate identifier in two deliveries" }]);
  const result = explainRecord(archive, name, sample.id);
  assert.equal(result.known, true);
  if (!result.known) throw new Error("no conflict output");
  assert.equal(result.type, "competing identity");
  assert.deepEqual(result.evidence.map(x => x.source), ["EXTRA", "PROOF"]);
  assert.deepEqual(explainRecord(archive, name, "NOT-PRESENT"), { known: false, diagnostic: "not present in session" });
  const order = releaseReadiness(archive, name, "ORDER-1");
  assert.equal(order.known, true);
  if (!order.known) throw new Error("release no longer traceable");
  assert.equal(order.desired[0].result, "contested");
  assert.equal(order.usable, 0);
});

test("historical decision changes explain actual reservations and pending publication", () => {
  const early = view([], 550);
  const final = view();
  const report = compareDecisions(early, final, name, 1);
  assert.deepEqual(report.states, { appeared: 1, removed: 0, changed: 1, equivalent: 1 });
  assert.equal(report.rows.length, 1);
  assert.equal(report.omitted, 1);
  assert.equal(report.oldCapacity, 2);
  assert.equal(report.currentCapacity, 2);
  const close = planSession(early, "OTHER");
  assert.equal(close.found, false);
});

test("learner history and operator activity only expose sources in the matching scope", () => {
  const registry = view();
  const progress = learnerProgress(registry, "LIN", 480, 2);
  assert.equal(progress.held, 0);
  assert.equal(progress.usable, 1);
  assert.equal(progress.sessions[0].current, true);
  assert.equal(progress.sessions[0].seats, 3);
  assert.equal(progress.sessions[0].samples[0].published, true);
  const activity = operatorActivity(registry, "GUIDE", "JOINT", 2);
  assert.deepEqual(activity.counts, { reservations: 1, decisions: 1, releases: 1, allowed: 3, rejected: 0 });
  assert.equal(activity.omitted, 1);
  assert.ok(activity.items.every(x => x.source.length > 0));
});

test("instrument overlap uses half-open bookings and carries the corresponding grants", () => {
  const { first, session } = standard();
  const registry = view([
    { ...session, id: "ADJACENT", start: 700, stop: 900, totalSeats: 8 },
    { ...session, id: "OVERLAP", start: 600, stop: 800, totalSeats: 9 },
    { ...first, id: "OTHER-SEAT", session: "OVERLAP", person: "WANG", reserved: 4 },
    { ...first, id: "ADJ-SEAT", session: "ADJACENT", person: "WEN", reserved: 2 },
  ]);
  const schedule = instrumentSchedule(registry, "LATHE", 300, 850, 2);
  assert.equal(schedule.peakConcurrent, 2);
  assert.equal(schedule.peakReservedSeats, 7);
  assert.equal(schedule.omitted, 1);
  const overlap = simultaneousReservations(registry, "LATHE", 300, 850, 2);
  assert.equal(overlap.overlappingSeconds, 200);
  assert.deepEqual(overlap.intervals.map(row => [row.start, row.until]), [[600, 700], [700, 800]]);
  assert.ok(overlap.intervals[1].evidence.some(row => row.source === "EXTRA"));
});

test("pending rollup connects independent returns to the affected order without inflating material counts", () => {
  const { review } = standard();
  const registry = view([{ ...review, id: "RETURN-2", at: 700, outcome: "return" }]);
  const reasons = pendingAnalysis(registry, name, 5);
  assert.equal(reasons.found, true);
  if (!reasons.found) throw new Error("pending analysis unavailable");
  assert.equal(reasons.affectedSamples, 1);
  assert.deepEqual(reasons.causes[0].orders, ["ORDER-1"]);
  const overview = materialSummary(registry, "DEMO", 3);
  assert.deepEqual(overview.totals, { samples: 1, ready: 0, held: 1, minutes: 2 });
  assert.equal(overview.laboratories[0].authors, 1);
  assert.deepEqual(overview.rows[0].orderIds, []);
});

test("audit merges adjacent evidence ranges across publication paperwork", () => {
  const registry = view();
  const reports = releaseAudit(registry, "CLASSROOM", 2);
  assert.equal(reports.committed, 1);
  assert.equal(reports.unresolved, 0);
  assert.equal(reports.laboratories[0].matchedSamples, 1);
  assert.equal(reports.sources.length, 2);
  assert.deepEqual(reports.sources.map(row => row.parts.length), [1, 1]);
  assert.equal(reports.evidenceBytes, delivered().PROOF.length + delivered().START.length);
});

test("timeline clips configured authorization to the actual interval and rejects invalid limits", () => {
  const terms = dutyEvidence(view(), name, "GUIDE", 0, 900, 12);
  assert.equal(terms.found, true);
  if (!terms.found) throw new Error("duty view missing");
  assert.equal(terms.possible, 900);
  assert.equal(terms.confirmed, 827);
  assert.deepEqual(terms.intervals.map(x => [x.from, x.to, x.reason]), [
    [0, 13, "not yet granted"], [13, 840, null], [840, 900, "expired"],
  ]);
  assert.throws(() => dutyEvidence(view(), name, "GUIDE", 1, 1, 3), /authority range end/);
});
