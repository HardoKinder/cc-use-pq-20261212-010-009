import { sortEvidence, type Pointer, type Registry } from "../registry/catalogue.js";
import { integer, token } from "../stream/sample.js";
import { planSession } from "./decision.js";

type Unit = { start: number; until: number; refs: Pointer[] };

function countRanges(refs: readonly Pointer[]) {
  const present = new Map<string, Unit[]>();
  for (const point of sortEvidence(refs)) {
    const current = present.get(point.source) ?? [];
    const previous = current.at(-1);
    if (previous && previous.until >= point.from) {
      previous.until = Math.max(previous.until, point.to);
      previous.refs.push(point);
    } else {
      current.push({ start: point.from, until: point.to, refs: [point] });
    }
    present.set(point.source, current);
  }
  return Array.from(present, ([source, ranges]) => ({
    source, bytes: ranges.reduce((sum, x) => sum + x.until - x.start, 0),
    parts: ranges.map(x => ({ from: x.start, to: x.until, pieces: x.refs.length })),
  }));
}

export function releaseAudit(registry: Registry, audience: string, limit: number) {
  token(audience);
  integer(limit, 1, 200, "publication audit limit");
  const use: Pointer[] = [];
  const byLab = new Map<string, { clear: number; pending: number; sampleIds: Set<string> }>();
  const summary = [];
  let unresolved = 0;
  for (const { item } of registry.byKind("session")) {
    const plan = planSession(registry, item.id);
    if (!plan.found) continue;
    for (const order of plan.releases) {
      if (order.audience !== audience) continue;
      const entry = byLab.get(plan.lab) ?? { clear: 0, pending: 0, sampleIds: new Set<string>() };
      if (order.state === "ready") {
        entry.clear++;
        for (const key of order.usable) entry.sampleIds.add(key);
        use.push(...order.references);
      } else {
        entry.pending++;
        unresolved++;
      }
      if (summary.length < limit) {
        summary.push({ order: order.release, session: item.id, state: order.state,
          sampleCount: order.usable.length, reasons: order.reasons, references: order.references.length });
      }
      byLab.set(plan.lab, entry);
    }
  }
  const committed = Array.from(byLab.values()).reduce((sum, row) => sum + row.clear, 0);
  const sources = countRanges(use);
  return { audience, committed, unresolved, summary, omitted: committed + unresolved - summary.length,
    laboratories: Array.from(byLab).sort(([a], [b]) => a.localeCompare(b, "en"))
      .map(([name, report]) => ({ name, clear: report.clear, pending: report.pending, matchedSamples: report.sampleIds.size })),
    evidenceBytes: sources.reduce((sum, row) => sum + row.bytes, 0), sources };
}
