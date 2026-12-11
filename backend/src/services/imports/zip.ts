/**
 * Reading a ZIP of e-books where it lies on disk, one file at a time: a 4 GB
 * archive is never held in memory, only the book being taken out of it.
 *
 * The directory at the end of the ZIP says what it holds and where; a file is
 * then read from its local header and inflated with zlib, its size and CRC-32
 * checked against the directory. ZIP64 (archives past 4 GB or 65,535 files)
 * is understood. Names are read as UTF-8 when flagged or valid as such, and
 * otherwise in code page 850, which French Windows wrote them in.
 *
 * Only what Windows, macOS and 7-Zip write is read: files stored or deflated,
 * not encrypted, in one part.
 */

import { createReadStream } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32, createInflateRaw } from "node:zlib";
import * as cpexcel from "xlsx/dist/cpexcel.full.mjs";
import type { CP$Module } from "xlsx/dist/cpexcel.full.mjs";

/** The module's code pages: its declarations put them under a default export it does not have. */
const codepages = cpexcel as unknown as CP$Module;

export interface ZipEntry {
  /** Its path in the ZIP, "/" between folders, as its maker meant it. */
  name: string;
  size: number;
  compressedSize: number;
  /** 0 stored, 8 deflated; anything else cannot be read here. */
  method: number;
  crc: number;
  /** Protected with a password in the ZIP. */
  encrypted: boolean;
  /** Where its local header starts. */
  offset: number;
}

export type ZipProblemCode = "NOT_ZIP" | "DAMAGED" | "SPLIT" | "TOO_MANY" | "LOCKED" | "COMPRESSION" | "TOO_LARGE";

/** What is wrong with the ZIP, or with one file in it. */
export class ZipProblem extends Error {
  constructor(
    readonly code: ZipProblemCode,
    message: string,
  ) {
    super(message);
  }
}

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const LOCATOR64 = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** Far beyond any shelf of books; past this the directory is not read. */
const MAX_ENTRIES = 50_000;
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;

const NOT_ZIP = "This is not a ZIP file. Put the e-books in a ZIP (on Windows: select them, right-click, Send to, Compressed folder).";
const DAMAGED = "This ZIP is damaged or cut short. Make it again and upload it again.";

async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
    if (!bytesRead) break;
    done += bytesRead;
  }
  if (done < length) throw new ZipProblem("DAMAGED", DAMAGED);
  return buffer;
}

function decodeName(raw: Buffer, utf8: boolean): string {
  if (utf8 || raw.every((b) => b < 0x80)) return raw.toString("utf8");
  try {
    // Unflagged but UTF-8 all the same, as many tools write.
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    return codepages.utils.decode(850, raw);
  }
}

/** Every file in the ZIP (folders left out), in the order its directory lists them. */
export async function readZipDirectory(path: string): Promise<ZipEntry[]> {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    if (size < 22) throw new ZipProblem("NOT_ZIP", NOT_ZIP);
    const tailStart = Math.max(0, size - (22 + 0xffff));
    const tail = await readAt(handle, tailStart, size - tailStart);
    let at = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD && i + 22 + tail.readUInt16LE(i + 20) <= tail.length) {
        at = i;
        break;
      }
    }
    if (at < 0) throw new ZipProblem("NOT_ZIP", NOT_ZIP);

    let count = tail.readUInt16LE(at + 10);
    let directorySize = tail.readUInt32LE(at + 12);
    let directoryOffset = tail.readUInt32LE(at + 16);
    if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
      const locatorAt = tailStart + at - 20;
      const locator = locatorAt >= 0 ? await readAt(handle, locatorAt, 20) : null;
      if (!locator || locator.readUInt32LE(0) !== LOCATOR64) throw new ZipProblem("DAMAGED", DAMAGED);
      const record = await readAt(handle, Number(locator.readBigUInt64LE(8)), 56);
      if (record.readUInt32LE(0) !== EOCD64) throw new ZipProblem("DAMAGED", DAMAGED);
      count = Number(record.readBigUInt64LE(32));
      directorySize = Number(record.readBigUInt64LE(40));
      directoryOffset = Number(record.readBigUInt64LE(48));
    } else if (tail.readUInt16LE(at + 4) !== 0) {
      throw new ZipProblem("SPLIT", "This ZIP is split into several parts. Make it again as one file.");
    }
    if (count > MAX_ENTRIES || directorySize > MAX_DIRECTORY_BYTES) {
      throw new ZipProblem("TOO_MANY", `A ZIP can hold ${MAX_ENTRIES.toLocaleString("en")} files at most. Split it into several.`);
    }
    if (directoryOffset + directorySize > size) throw new ZipProblem("DAMAGED", DAMAGED);

    const directory = await readAt(handle, directoryOffset, directorySize);
    const entries: ZipEntry[] = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > directory.length || directory.readUInt32LE(p) !== CENTRAL) throw new ZipProblem("DAMAGED", DAMAGED);
      const flags = directory.readUInt16LE(p + 8);
      const method = directory.readUInt16LE(p + 10);
      const crc = directory.readUInt32LE(p + 16);
      let compressedSize = directory.readUInt32LE(p + 20);
      let fileSize = directory.readUInt32LE(p + 24);
      const nameLength = directory.readUInt16LE(p + 28);
      const extraLength = directory.readUInt16LE(p + 30);
      const commentLength = directory.readUInt16LE(p + 32);
      let offset = directory.readUInt32LE(p + 42);
      const rawName = directory.subarray(p + 46, p + 46 + nameLength);
      const extra = directory.subarray(p + 46 + nameLength, p + 46 + nameLength + extraLength);

      let unicodeName: string | null = null;
      for (let e = 0; e + 4 <= extra.length; ) {
        const id = extra.readUInt16LE(e);
        const data = extra.subarray(e + 4, e + 4 + extra.readUInt16LE(e + 2));
        if (id === 0x0001) {
          // ZIP64: the values too large for their place, in this order.
          let q = 0;
          const next = () => {
            const value = q + 8 <= data.length ? Number(data.readBigUInt64LE(q)) : NaN;
            q += 8;
            return value;
          };
          if (fileSize === 0xffffffff) fileSize = next();
          if (compressedSize === 0xffffffff) compressedSize = next();
          if (offset === 0xffffffff) offset = next();
        } else if (id === 0x7075 && data.length > 5 && data[0] === 1 && data.readUInt32LE(1) === crc32(rawName)) {
          // Info-ZIP's UTF-8 name, still about the name it was written for.
          unicodeName = data.subarray(5).toString("utf8");
        }
        e += 4 + data.length;
      }
      if (![fileSize, compressedSize, offset].every(Number.isFinite)) throw new ZipProblem("DAMAGED", DAMAGED);
      p += 46 + nameLength + extraLength + commentLength;

      const name = (unicodeName ?? decodeName(rawName, (flags & 0x800) !== 0)).normalize("NFC").replace(/\\/g, "/");
      if (name.endsWith("/")) continue;
      entries.push({ name, size: fileSize, compressedSize, method, crc, encrypted: (flags & 1) !== 0, offset });
    }
    return entries;
  } finally {
    await handle.close();
  }
}

/** Why a file in the ZIP cannot be taken out, or null. Known from the directory alone. */
export function unreadable(entry: ZipEntry, maxBytes: number): ZipProblem | null {
  if (entry.encrypted) return new ZipProblem("LOCKED", "This file is protected with a password in the ZIP.");
  if (entry.method !== 0 && entry.method !== 8) {
    return new ZipProblem("COMPRESSION", "This file is compressed in a way that cannot be read. Make the ZIP with Windows or with 7-Zip's Deflate.");
  }
  if (entry.size > maxBytes) return new ZipProblem("TOO_LARGE", `This file is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  return null;
}

/** One file of the ZIP, taken out and checked. */
export async function readZipEntry(path: string, entry: ZipEntry, maxBytes: number): Promise<Buffer> {
  const problem = unreadable(entry, maxBytes);
  if (problem) throw problem;
  if (entry.size === 0) return Buffer.alloc(0);

  const handle = await open(path, "r");
  let start: number;
  try {
    const local = await readAt(handle, entry.offset, 30);
    if (local.readUInt32LE(0) !== LOCAL) throw new ZipProblem("DAMAGED", DAMAGED);
    start = entry.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  } finally {
    await handle.close();
  }

  const out = Buffer.allocUnsafe(entry.size);
  let written = 0;
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (written + chunk.length > out.length) return done(new ZipProblem("DAMAGED", DAMAGED));
      chunk.copy(out, written);
      written += chunk.length;
      done();
    },
  });
  const source = createReadStream(path, { start, end: start + entry.compressedSize - 1 });
  try {
    if (entry.method === 8) await pipeline(source, createInflateRaw(), sink);
    else await pipeline(source, sink);
  } catch (err) {
    if (err instanceof ZipProblem) throw err;
    throw new ZipProblem("DAMAGED", `This file is damaged in the ZIP (${(err as Error).message}).`);
  }
  if (written !== entry.size || crc32(out) !== entry.crc) {
    throw new ZipProblem("DAMAGED", "This file is damaged in the ZIP: what comes out is not what went in.");
  }
  return out;
}

/** Folders and files no one put there on purpose: macOS's __MACOSX and "._" twins, ".DS_Store". */
export const isHidden = (name: string) => name.split("/").some((part) => part.startsWith(".") || part === "__MACOSX");

export const isEbookName = (name: string) => /\.(pdf|epub)$/i.test(name) && !isHidden(name);

/** A spreadsheet, not the "~$" lock file Excel leaves beside an open one. */
export const isListName = (name: string) => /\.(xlsx|xls|ods|csv)$/i.test(name) && !isHidden(name) && !/(^|\/)~\$/.test(name);

export const baseName = (name: string) => name.slice(name.lastIndexOf("/") + 1);
