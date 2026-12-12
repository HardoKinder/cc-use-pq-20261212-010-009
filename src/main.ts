import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { explainRecord, compareDecisions } from "./training/conflicts.js";
import { instrumentSchedule, simultaneousReservations } from "./training/overlap.js";
import { materialSummary, pendingAnalysis } from "./training/materials.js";
import { dutyEvidence, releaseReadiness } from "./training/handoffs.js";
import { learnerProgress, operatorActivity } from "./training/progress.js";
import { integer, token } from "./stream/sample.js";
import { loadLab, readObject } from "./registry/sources.js";
import { sourceWindow, probeSource, diagnosticTotals } from "./registry/diagnostics.js";
import { planSession, publicationTable } from "./publication/decision.js";
import { checkReceipt, seal } from "./publication/receipt.js";
import { prepareOrders, verifyTransport } from "./publication/transport.js";
import { releaseAudit } from "./publication/audits.js";

const HELP = [
  "survey MANIFEST BLOCK",
  "session MANIFEST BLOCK TIME SESSION",
  "audience MANIFEST BLOCK TIME AUDIENCE",
  "source MANIFEST BLOCK TIME SOURCE FROM TO LIMIT",
  "source-totals MANIFEST BLOCK TIME SOURCE",
  "probe MANIFEST BLOCK TIME SOURCE FROM TO",
  "explain MANIFEST BLOCK TIME SESSION RECORD",
  "schedule MANIFEST BLOCK TIME INSTRUMENT FROM TO LIMIT",
  "overlap MANIFEST BLOCK TIME INSTRUMENT FROM TO LIMIT",
  "materials MANIFEST BLOCK TIME MATERIAL LIMIT",
  "pending MANIFEST BLOCK TIME SESSION LIMIT",
  "duties MANIFEST BLOCK TIME SESSION OPERATOR FROM TO LIMIT",
  "readiness MANIFEST BLOCK TIME SESSION ORDER",
  "learner MANIFEST BLOCK TIME PERSON LIMIT",
  "operator MANIFEST BLOCK TIME PERSON COURSE LIMIT",
  "audit MANIFEST BLOCK TIME AUDIENCE LIMIT",
  "compare MANIFEST BLOCK FIRST SESSION NEXT LIMIT",
  "release MANIFEST BLOCK TIME SESSION ORDER DEST",
  "replay MANIFEST BLOCK TIME RECEIPT",
  "transport MANIFEST BLOCK TIME REQUESTS BUDGET",
].join("\n");

function count(text: string, high: number, label: string, min = 1) {
  if (!/^(0|[1-9][0-9]{0,9})$/.test(text)) throw new RangeError("invalid " + label);
  return integer(Number(text), min, high, label);
}

function seconds(text: string) {
  return count(text, 4_102_444_800, "laboratory time", 0);
}

function offset(text: string) {
  return count(text, 12 * 1024 * 1024, "physical source offset", 0);
}

function limit(text: string) {
  return count(text, 200, "result limit");
}

function requests(raw: unknown) {
  if (!Array.isArray(raw)) throw new RangeError("publication request list expected");
  return raw.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).length !== 3) {
      throw new RangeError("each transport request needs session, order and audience");
    }
    return { session: token(item.session), order: token(item.order), audience: token(item.audience) };
  });
}

export async function command(args: string[]) {
  const [action, manifest, size, cutoff, ...params] = args;
  if (!action || action === "--help") return HELP;
  const width = count(size, 65_536, "stream chunk size");
  const { archive, reader } = await loadLab(await readObject(manifest), width);
  if (action === "survey") return { sources: archive.summary() };
  if (action === "replay") {
    const receipt = await readObject(params[0]);
    return checkReceipt(receipt, at => archive.view(at), reader);
  }
  const at = seconds(cutoff);
  const view = archive.view(at);
  switch (action) {
    case "session": return planSession(view, token(params[0]));
    case "audience": return publicationTable(view, token(params[0]));
    case "source": return sourceWindow(view, token(params[0]), offset(params[1]), offset(params[2]), limit(params[3]));
    case "source-totals": return diagnosticTotals(view, token(params[0]));
    case "probe": return probeSource(reader, { source: token(params[0]), from: offset(params[1]), to: offset(params[2]) }, width);
    case "explain": return explainRecord(view, token(params[0]), token(params[1]));
    case "schedule": return instrumentSchedule(view, token(params[0]), seconds(params[1]), seconds(params[2]), limit(params[3]));
    case "overlap": return simultaneousReservations(view, token(params[0]), seconds(params[1]), seconds(params[2]), limit(params[3]));
    case "materials": return materialSummary(view, token(params[0]), limit(params[1]));
    case "pending": return pendingAnalysis(view, token(params[0]), limit(params[1]));
    case "duties": return dutyEvidence(view, token(params[0]), token(params[1]), seconds(params[2]), seconds(params[3]), limit(params[4]));
    case "readiness": return releaseReadiness(view, token(params[0]), token(params[1]));
    case "learner": return learnerProgress(view, token(params[0]), at, limit(params[1]));
    case "operator": return operatorActivity(view, token(params[0]), token(params[1]), limit(params[2]));
    case "audit": return releaseAudit(view, token(params[0]), limit(params[1]));
    case "compare": return compareDecisions(view, archive.view(seconds(params[1])), token(params[0]), limit(params[2]));
    case "release": {
      const result = await seal(view, reader, token(params[0]), token(params[1]), at);
      if (!result.ok) return result;
      await writeFile(params[2], JSON.stringify(result.receipt) + "\n", { flag: "wx" });
      return { ok: true as const, saved: params[2], digest: result.receipt.digest };
    }
    case "transport": {
      const list = requests(await readObject(params[0]));
      const result = await prepareOrders(view, reader, list, at, count(params[1], 6 * 1024 * 1024, "dispatch allowance"));
      const verified = await verifyTransport(result, time => archive.view(time));
      return { ...result, verified };
    }
    default: throw new RangeError(HELP);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = await command(process.argv.slice(2));
    process.stdout.write((typeof result === "string" ? result : JSON.stringify(result, null, 2)) + "\n");
  } catch (error) {
    process.exitCode = 1;
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  }
}
