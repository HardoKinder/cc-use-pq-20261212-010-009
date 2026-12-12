import assert from "node:assert/strict";
import { link, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bytes, delivered, fromBuffers, standard } from "../examples/laboratory.js";
import { command } from "../src/main.js";
import { diagnosticTotals, probeSource, sourceWindow } from "../src/registry/diagnostics.js";
import { loadLab } from "../src/registry/sources.js";
import { checkReceipt, seal } from "../src/publication/receipt.js";
import { prepareOrders, verifyTransport } from "../src/publication/transport.js";

const request = { session: "PRACTICE", audience: "CLASSROOM", order: "ORDER-1" };

function nominal() {
  const { catalogue, reader } = fromBuffers(delivered(), 7);
  return { catalogue, reader, view: catalogue.view(800) };
}

test("historical receipts replay across chunk sizes and use the recorded cutoff", async () => {
  const first = nominal();
  const decision = await seal(first.view, first.reader, request.session, request.order, 800);
  assert.equal(decision.ok, true);
  if (!decision.ok) throw new Error("valid release could not be sealed");
  const next = fromBuffers(delivered(), 1);
  const valid = await checkReceipt(decision.receipt, time => {
    assert.equal(time, 800);
    return next.catalogue.view(time);
  }, next.reader);
  assert.deepEqual(valid, { ok: true, session: "PRACTICE", order: "ORDER-1", audience: "CLASSROOM", samples: ["WOOD-1"] });
  assert.equal(decision.receipt.proof.length, 6);
  assert.deepEqual(decision.receipt.proof.map(part => part.source), ["PROOF", "PROOF", "PROOF", "START", "START", "START"]);
});

test("proof failure reports source bytes separately from an unreplayable publication decision", async () => {
  const src = nominal();
  const decision = await seal(src.view, src.reader, request.session, request.order, 800);
  assert.ok(decision.ok);
  const missing = { async slice() { return Buffer.alloc(0); } };
  const bad = await checkReceipt(decision.receipt, time => src.catalogue.view(time), missing);
  assert.equal(bad.ok, false);
  if (bad.ok) throw new Error("missing bytes were accepted");
  assert.equal(bad.reason, "physical original changed");
  const absent = await checkReceipt(decision.receipt, () => src.catalogue.view(300), src.reader);
  assert.deepEqual(absent, { ok: false, reason: "publication decision differs at saved cutoff" });
  const changed = await checkReceipt({ ...decision.receipt, audience: "VISITORS" }, time => src.catalogue.view(time), src.reader);
  assert.deepEqual(changed, { ok: false, reason: "publication digest changed" });
});

test("the serialized certificate rejects duplicate evidence and unexpected header fields", async () => {
  const src = nominal();
  const resolved = await seal(src.view, src.reader, request.session, request.order, 800);
  assert.ok(resolved.ok);
  const saved = resolved.receipt;
  const other = { ...saved, proof: [...saved.proof, saved.proof.at(-1)] };
  const fn = (time: number) => src.catalogue.view(time);
  assert.deepEqual(await checkReceipt(other, fn, src.reader),
    { ok: false, reason: "publication references are outside the canonical allowance" });
  assert.deepEqual(await checkReceipt({ ...saved, operator: "GUIDE" }, fn, src.reader),
    { ok: false, reason: "incorrect receipt fields" });
  assert.deepEqual(await checkReceipt({ ...saved, schema: "OLDER" }, fn, src.reader),
    { ok: false, reason: "unsupported receipt version" });
});

test("transport budget is based on actual referenced bytes, with evidence reusable at the same audience", async () => {
  const item = standard();
  const archive = fromBuffers({ ...delivered(), SECOND: bytes([{ ...item.release, id: "ORDER-2" }]) }, 12);
  const view = archive.catalogue.view(800);
  const orders = [request, { ...request, order: "ORDER-2" }];
  const prepared = await prepareOrders(view, archive.reader, orders, 800, 4096);
  assert.deepEqual(prepared.decisions.map(row => row.status), ["packed", "packed"]);
  assert.equal(prepared.decisions[0].bytes + prepared.decisions[1].bytes, prepared.consumed);
  assert.ok(prepared.decisions[1].bytes < prepared.decisions[0].bytes);
  const limited = await prepareOrders(view, archive.reader, orders, 800, prepared.consumed - 1);
  assert.deepEqual(limited.decisions.map(row => row.status), ["packed", "held"]);
  const verified = await verifyTransport(prepared, time => archive.catalogue.view(time));
  assert.equal(verified.ok, true);
  assert.equal(verified.orders.length, 2);
});

test("a destination mismatch and a pending order leave the byte budget untouched", async () => {
  const item = standard();
  const archive = fromBuffers({ ...delivered(), OTHER: bytes([{ ...item.release, id: "ORDER-2", operator: "UNKNOWN" }]) }, 13);
  const result = await prepareOrders(archive.catalogue.view(800), archive.reader,
    [{ ...request, audience: "VISITORS" }, { ...request, order: "ORDER-2" }], 800, 4096);
  assert.equal(result.consumed, 0);
  assert.equal(result.remaining, 4096);
  assert.deepEqual(result.groups, []);
  assert.deepEqual(result.decisions.map(row => row.reason), [
    "publication belongs to a different audience", "publication has not been cleared",
  ]);
  const verified = await verifyTransport(result, time => archive.catalogue.view(time));
  assert.equal(verified.ok, false);
});

test("a received transport validates its payload ranges and assembled count", async () => {
  const archive = nominal();
  const packet = await prepareOrders(archive.view, archive.reader, [request], 800, 4096);
  const get = (at: number) => archive.catalogue.view(at);
  const group = packet.groups[0];
  await assert.rejects(verifyTransport({ ...packet, groups: [group, group] }, get), /duplicate transport audience/);
  await assert.rejects(verifyTransport({ ...packet, groups: [
    { ...group, pieces: [...group.pieces, group.pieces[0]] },
  ] }, get), /duplicate material/);
  await assert.rejects(verifyTransport({ ...packet, budget: packet.consumed - 1 }, get), /outside declared budget/);
  assert.equal((await verifyTransport({ ...packet, consumed: packet.consumed - 1 }, get)).ok, false);
});

test("a range query and probe preserve offsets across chunk boundaries and under source truncation", async () => {
  const input = delivered();
  const cut = { ...input, PROOF: input.PROOF.subarray(0, -1) };
  const lab = fromBuffers(cut, 1);
  const view = lab.catalogue.view(800);
  const count = diagnosticTotals(view, "PROOF");
  assert.equal(count.regions, 1);
  assert.equal(count.rejectedBytes, view.diagnostics[0].to - view.diagnostics[0].from);
  const results = sourceWindow(view, "PROOF", 0, cut.PROOF.length, 10);
  assert.deepEqual(results.reading.map(x => x.status), ["accepted", "accepted", "gap"]);
  assert.equal(results.total, 3);
  assert.equal(results.omitted, 0);
  assert.equal(sourceWindow(view, "PROOF", 0, cut.PROOF.length, 1).omitted, 2);
  const physical = results.reading[0].point;
  const direct = await probeSource(lab.reader, physical, 65_536);
  const single = await probeSource(lab.reader, physical, 1);
  assert.deepEqual(direct, single);
  assert.ok(direct.found);
  assert.equal(direct.document.kind, "sample");
  const gap = await probeSource(lab.reader, results.reading[2].point, 2);
  assert.equal(gap.found, false);
  assert.equal((await probeSource(lab.reader, { ...physical, source: "MISSING" }, 3)).found, false);
});

test("CLI physically saves a verified receipt and rejects a subsequent overwrite", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lab-practice-"));
  try {
    const [first, second, manifest, proof] = ["first", "second", "manifest.json", "proof.json"].map(name => join(dir, name));
    const raw = delivered();
    const sources = [{ name: "START", path: first }, { name: "PROOF", path: second }];
    await Promise.all([writeFile(first, raw.START), writeFile(second, raw.PROOF), writeFile(manifest, JSON.stringify(sources))]);
    assert.deepEqual(await command(["session", manifest, "1", "800", request.session]),
      await command(["session", manifest, "1048", "800", request.session]));
    const saved = await command(["release", manifest, "16", "800", request.session, request.order, proof]);
    assert.equal(typeof saved === "object" && "ok" in saved && saved.ok, true);
    const original = await readFile(proof, "utf8");
    await assert.rejects(command(["release", manifest, "16", "800", request.session, request.order, proof]), { code: "EEXIST" });
    assert.equal(await readFile(proof, "utf8"), original);
    assert.deepEqual(await command(["replay", manifest, "1", "800", proof]),
      { ok: true, session: "PRACTICE", order: "ORDER-1", audience: "CLASSROOM", samples: ["WOOD-1"] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a changed source and a physical duplicate cannot silently substitute for original evidence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lab-original-"));
  try {
    const first = join(dir, "first");
    const other = join(dir, "other");
    const raw = delivered();
    await writeFile(first, raw.START);
    await link(first, other);
    const loaded = await loadLab([{ name: "START", path: first }], 4);
    assert.equal(loaded.archive.summary()[0].examinedBytes, raw.START.length);
    assert.deepEqual(await loaded.reader.slice("START", 0, 20), raw.START.subarray(0, 20));
    await assert.rejects(loadLab([{ name: "START", path: first }, { name: "OTHER", path: other }], 4), /same physical source/);
    await writeFile(first, raw.START.subarray(0, -5));
    assert.deepEqual(await loaded.reader.slice("START", 0, 20), Buffer.alloc(0));
    await assert.rejects(loadLab([{ name: "LAB", path: dir }], 4), /bounded regular file/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
