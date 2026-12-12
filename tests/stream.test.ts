import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { bytes, delivered, fromBuffers, standard } from "../examples/laboratory.js";
import { Catalogue, sortEvidence } from "../src/registry/catalogue.js";
import { MAX_SOURCE, frame, readFrames, Reader } from "../src/stream/reader.js";
import { integer, parseDocument, token } from "../src/stream/sample.js";

function read(raw: Buffer, edges: number[]) {
  const reader = new Reader(parseDocument);
  let start = 0;
  const out = [];
  for (const end of edges) {
    out.push(...reader.push(raw.subarray(start, end)));
    start = end;
  }
  if (start < raw.length) out.push(...reader.push(raw.subarray(start)));
  out.push(...reader.finish());
  return out;
}

test("all two-block splits preserve agreement, offsets and multibyte labels", () => {
  const fixture = standard();
  const sequence = bytes([fixture.sample, fixture.review, fixture.release]);
  const expected = read(sequence, []);
  const middle = sequence.indexOf(Buffer.from("🌱"));
  assert.ok(middle > 0);
  for (let cut = 0; cut < sequence.length; cut++) {
    assert.deepEqual(read(sequence, [cut]), expected);
  }
  assert.deepEqual(read(sequence, [middle + 1, middle + 2, middle + 3]), expected);
  assert.equal(expected.length, 3);
  assert.equal(expected[0].from, 0);
  assert.equal(expected[2].to, sequence.length);
});

test("a loss at end of one source never borrows bytes from another source", () => {
  const sources = delivered();
  const shortened = { ...sources, START: sources.START.subarray(0, -2) };
  const { catalogue } = fromBuffers(shortened, 1);
  const current = catalogue.view(800);
  const gap = current.diagnostics[0];
  assert.equal(gap.source, "START");
  assert.equal(gap.reason, "source ended during a frame");
  assert.equal(gap.to, shortened.START.length);
  assert.equal(current.byKind("sample").length, 1);
  assert.equal(current.byKind("booking").length, 0);
  assert.equal(current.byKind("release").length, 1);
});

test("outer noise and an incomplete next frame are marked against different byte ranges", () => {
  const fixture = standard();
  const okay = frame(fixture.permit);
  const bad = frame(fixture.first).subarray(0, -9);
  const noise = Buffer.from("unbundled lab note\n");
  const all = Buffer.concat([okay, noise, bad]);
  const edges = Array.from({ length: all.length }, (_, i) => i + 1);
  const result = read(all, edges);
  assert.deepEqual(result.map(x => [x.type, x.from, x.to]), [
    ["sample", 0, okay.length],
    ["gap", okay.length, okay.length + noise.length],
    ["gap", okay.length + noise.length, all.length],
  ]);
  assert.equal(result[1].type === "gap" ? result[1].reason : "", "unframed material");
  assert.equal(result[2].type === "gap" ? result[2].reason : "", "source ended during a frame");
});

test("an incomplete header and a complete source resume on the verified next start marker", () => {
  const prefix = Buffer.from([0x1e, 0x31, 0x20]);
  const good = frame(standard().session);
  const combined = Buffer.concat([prefix, good]);
  const result = read(combined, [2, 3, 4, 8]);
  assert.equal(result.length, 2);
  assert.equal(result[0].type, "gap");
  assert.equal(result[0].to, prefix.length);
  assert.equal(result[1].type, "sample");
  assert.equal(result[1].from, prefix.length);
  assert.equal(result[1].to, combined.length);
});

test("unknown body fields are diagnosed and do not discard adjacent readable records", () => {
  const spec = standard();
  const unrecognized = frame({ ...spec.sample, displayOnly: true });
  const input = Buffer.concat([frame(spec.first), unrecognized, frame(spec.release)]);
  const result = read(input, [3, 19, 60, 180]);
  assert.deepEqual(result.map(row => row.type), ["sample", "gap", "sample"]);
  const gap = result[1];
  if (gap.type !== "gap") throw new Error("unknown record was accepted");
  assert.equal(gap.reason, "body cannot be read as a sample");
  assert.equal(gap.to - gap.from, unrecognized.length);
});

test("the declared frame budget is bounded before reading the body", () => {
  const prefix = Buffer.from("\x1e1 70000\n");
  const good = frame(standard().first);
  const input = Buffer.concat([prefix, good]);
  const result = read(input, Array.from({ length: input.length }, (_, i) => i + 1));
  assert.equal(result[0].type === "gap" ? result[0].reason : "", "frame exceeds body limit");
  assert.equal(result.at(-1)?.type, "sample");
  const bounded = new Reader(parseDocument);
  assert.throws(() => bounded.push(Buffer.alloc(MAX_SOURCE + 1)), /source byte allowance/);
  assert.deepEqual(bounded.finish(), []);
  assert.deepEqual(bounded.finish(), []);
  assert.throws(() => bounded.push(good), /already closed/);
});

test("physical finish includes the source trailing byte even if the body itself is complete", () => {
  const payload = frame(standard().permit);
  const last = payload.subarray(0, -1);
  const observed = read(last, [last.length - 2]);
  assert.deepEqual(observed, [{ type: "gap", from: 0, to: last.length, reason: "source ended during a frame" }]);
  const again = Buffer.concat([last, frame(standard().first)]);
  const recovered = read(again, [last.length, last.length + 1]);
  assert.equal(recovered[0].type === "gap" ? recovered[0].reason : "", "body terminator is missing");
  assert.equal(recovered[1].type, "sample");
  assert.equal(recovered[1].from, last.length);
});

test("the async interface exposes the same records as chunk-by-chunk calls", async () => {
  const raw = delivered().PROOF;
  const blocks = [];
  for (let next = 0; next < raw.length; next += 11) blocks.push(raw.subarray(next, next + 11));
  const observed = [];
  for await (const row of readFrames(Readable.from(blocks), parseDocument)) observed.push(row);
  assert.deepEqual(observed, read(raw, []));
  await assert.rejects(async () => {
    for await (const row of readFrames(Readable.from(["not bytes"]), parseDocument)) void row;
  }, /must provide bytes/);
});

test("the catalogue validates offsets for the full write before changing state", () => {
  const archive = new Catalogue();
  archive.open("ONE");
  const row = standard().first;
  assert.throws(() => archive.write("ONE", [
    { type: "sample", from: 0, to: 15, item: parseDocument(row) },
    { type: "gap", from: 17, to: 19, reason: "wrong configured offset" },
  ]), /discontinuous/);
  assert.equal(archive.view(50).items.length, 0);
  assert.equal(archive.summary()[0].examinedBytes, 0);
  assert.throws(() => archive.open("ONE"), /duplicate source/);
  archive.write("ONE", [{ type: "sample", from: 0, to: 15, item: parseDocument(row) }]);
  archive.close("ONE");
  assert.equal(archive.summary()[0].closed, true);
  assert.throws(() => archive.write("ONE", []), /no open source/);
});

test("source ordering and repeated physical locations have deterministic catalogue output", () => {
  const spec = standard();
  const a = bytes([spec.sample, spec.session]);
  const b = bytes([{ ...spec.sample, label: "另一次试件" }, spec.session]);
  const first = fromBuffers({ A: a, B: b }, 1).catalogue.view(800);
  const second = fromBuffers({ B: b, A: a }, 4096).catalogue.view(800);
  assert.deepEqual(first.items, second.items);
  assert.deepEqual(first.contests, second.contests);
  assert.deepEqual(first.witness("PRACTICE").map(x => x.source), ["A", "B"]);
  assert.equal(first.contests[0].candidates.length, 2);
  assert.deepEqual(sortEvidence([...first.witness("PRACTICE"), ...first.witness("PRACTICE")]), first.witness("PRACTICE"));
});

test("registry event contract preserves identifier rules and edition-specific bounds", () => {
  const f = standard();
  assert.equal(token("LAB-05"), "LAB-05");
  assert.throws(() => token("lab-5"), /identifier/);
  assert.throws(() => integer(10.1, 1, 200, "seat"), /invalid seat/);
  assert.throws(() => parseDocument({ ...f.release, samples: ["WOOD-1", "WOOD-1"] }), /duplicate identifier/);
  assert.throws(() => parseDocument({ ...f.review, outcome: "maybe" }), /review outcome/);
  assert.throws(() => parseDocument({ ...f.permit, stop: f.permit.start }), /grant end/);
  assert.throws(() => parseDocument({ ...f.sample, label: "试件\n续行" }), /sample label/);
});
