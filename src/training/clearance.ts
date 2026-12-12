import type { Proven, Registry } from "../registry/catalogue.js";
import type { Grant, Session } from "../stream/sample.js";

export type Clearance =
  | { state: "granted"; proof: Proven<Grant> }
  | { state: "denied"; reason: "wrong scope" | "not yet granted" | "expired" | "no grant" };

export class Authorities {
  private readonly operators = new Map<string, Proven<Grant>[]>();

  constructor(registry: Registry) {
    for (const row of registry.byKind("grant")) {
      const key = row.item.operator + "/" + row.item.lab;
      const seen = this.operators.get(key) ?? [];
      seen.push(row);
      this.operators.set(key, seen);
    }
  }

  check(session: Session, operator: string, at: number): Clearance {
    const grants = this.operators.get(operator + "/" + session.lab);
    if (!grants?.length) return { state: "denied", reason: "no grant" };
    const scoped = grants.filter(row => row.item.course === session.course && row.item.instruments.includes(session.equipment));
    if (!scoped.length) return { state: "denied", reason: "wrong scope" };
    const issued = scoped.filter(row => row.item.at <= at && row.item.start <= at);
    if (!issued.length) return { state: "denied", reason: "not yet granted" };
    const current = issued.filter(row => row.item.stop > at);
    const winner = current.sort((a, b) => b.item.start - a.item.start || b.item.at - a.item.at
      || a.item.id.localeCompare(b.item.id, "en"))[0];
    return winner ? { state: "granted", proof: winner } : { state: "denied", reason: "expired" };
  }
}
