import { constants, createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { Catalogue } from "./catalogue.js";
import { MAX_SOURCE, readFrames } from "../stream/reader.js";
import { integer, parseDocument, token } from "../stream/sample.js";
import type { OriginalReader } from "../publication/receipt.js";

type Source = { name: string; path: string };
type FileIdentity = { size: bigint; dev: bigint; ino: bigint; mtimeNs: bigint; ctimeNs: bigint };

const MAX_TOTAL = 24 * 1024 * 1024;
const MAX_SOURCES = 24;

function specifications(raw: unknown): Source[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_SOURCES) {
    throw new RangeError("expected a nonempty ordered list of lab sources");
  }
  const labels = new Set<string>();
  const paths = new Set<string>();
  return raw.map(spec => {
    if (!spec || typeof spec !== "object" || Array.isArray(spec) || Object.keys(spec).length !== 2) {
      throw new RangeError("each source requires name and path");
    }
    const name = token(spec.name);
    if (typeof spec.path !== "string" || !spec.path.length || Buffer.byteLength(spec.path) > 1024 || spec.path.includes("\0")) {
      throw new RangeError("invalid source file path");
    }
    const path = resolve(spec.path);
    if (labels.has(name) || paths.has(path)) throw new RangeError("source name or physical file repeated");
    labels.add(name);
    paths.add(path);
    return { name, path };
  });
}

function same(a: FileIdentity, b: FileIdentity) {
  return a.size === b.size && a.dev === b.dev && a.ino === b.ino && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

async function outline(sources: Source[]) {
  let size = 0;
  const outline = new Map<string, { path: string; info: FileIdentity }>();
  const originals = new Set<string>();
  for (const { name, path } of sources) {
    const info = await stat(path, { bigint: true });
    const identity = `${info.dev}/${info.ino}`;
    if (!info.isFile() || info.size > BigInt(MAX_SOURCE)) throw new RangeError("lab source is not a bounded regular file");
    if (originals.has(identity)) throw new RangeError("same physical source declared more than once");
    originals.add(identity);
    size += Number(info.size);
    if (size > MAX_TOTAL) throw new RangeError("lab source group exceeds the read allowance");
    outline.set(name, { path, info });
  }
  return outline;
}

export async function loadLab(raw: unknown, block: number) {
  integer(block, 1, 65_536, "read block size");
  const planned = await outline(specifications(raw));
  const archive = new Catalogue();
  for (const [name, panel] of planned) {
    archive.open(name);
    const file = await open(panel.path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      if (!same(panel.info, await file.stat({ bigint: true }))) throw new RangeError("source changed before lab reading");
      const stream = createReadStream(panel.path, { fd: file.fd, highWaterMark: block, autoClose: false });
      for await (const row of readFrames(stream, parseDocument)) {
        archive.write(name, [row]);
      }
      if (!same(panel.info, await file.stat({ bigint: true }))) throw new RangeError("source changed during lab reading");
      archive.close(name);
    } finally {
      await file.close();
    }
  }
  const reader: OriginalReader = {
    async slice(name, start, end) {
      const item = planned.get(name);
      if (!item) return Buffer.alloc(0);
      integer(start, 0, MAX_SOURCE - 1, "range start");
      integer(end, start + 1, MAX_SOURCE, "range end");
      if (item.info.size < BigInt(end)) return Buffer.alloc(0);
      const handle = await open(item.path, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        if (!same(item.info, await handle.stat({ bigint: true }))) return Buffer.alloc(0);
        const segment = Buffer.alloc(end - start);
        let offset = 0;
        while (offset < segment.length) {
          const { bytesRead } = await handle.read(segment, offset, segment.length - offset, start + offset);
          if (!bytesRead) return segment.subarray(0, offset);
          offset += bytesRead;
        }
        return same(item.info, await handle.stat({ bigint: true })) ? segment : Buffer.alloc(0);
      } finally {
        await handle.close();
      }
    },
  };
  return { archive, reader };
}

export async function readObject(path: string, max = 1024 * 1024) {
  if (!path || path.includes("\0")) throw new RangeError("invalid laboratory document path");
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const begin = await file.stat({ bigint: true });
    if (!begin.isFile() || begin.size > BigInt(max)) throw new RangeError("laboratory document outside size allowance");
    const buffer = Buffer.alloc(Number(begin.size));
    let position = 0;
    while (position < buffer.length) {
      const { bytesRead } = await file.read(buffer, position, buffer.length - position, position);
      if (!bytesRead) throw new RangeError("laboratory document shortened");
      position += bytesRead;
    }
    if (!same(begin, await file.stat({ bigint: true }))) throw new RangeError("laboratory document changed during read");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer)) as unknown;
  } finally {
    await file.close();
  }
}
