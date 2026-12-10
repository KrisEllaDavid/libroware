/**
 * Reading e-books: who may open a file, the short-lived links that stream it,
 * and the stamped copy made for each reader.
 *
 * A link is minted by `openEbook` after the access check, and checked again on
 * every request it makes: an account deleted or a book withdrawn mid-reading
 * stops at the next page fetched, not when the link expires.
 *
 * When a book is stamped, the reader is served their own copy, for reading as
 * well as for download: a file saved from the browser carries their name too.
 * Copies are kept under STORAGE_ROOT/cache/stamped (one folder per file) so a
 * reader reopening a book does not wait for it again, and removed 30 days
 * after they were last read.
 */

import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import type { Book, StoredFile, User } from "@prisma/client";
import jwt from "jsonwebtoken";
import { config } from "../../config.js";
import type { Db } from "../../db.js";
import { getInstitution } from "../institution.js";
import { driverFor } from "../storage/drivers.js";
import { EPUB_MIME, stampEpub } from "./epub.js";
import { type Stamp, stampPdf } from "./pdf.js";

/** A reading link lasts a sitting; a download link only long enough to start. */
const READ_TTL_S = 12 * 3600;
const DOWNLOAD_TTL_S = 10 * 60;
/** Its own key: a reading link can never pass for a session token, or the reverse. */
const SECRET = createHash("sha256").update(`${config.jwtSecret}\u0000ebook-link`).digest();

interface LinkClaim {
  sub: string;
  file: string;
  dl: boolean;
}

export function signLink(userId: string, storedFileId: string, download: boolean) {
  const ttl = download ? DOWNLOAD_TTL_S : READ_TTL_S;
  const token = jwt.sign({ file: storedFileId, dl: download }, SECRET, { subject: userId, expiresIn: ttl });
  return {
    url: `/files/${storedFileId}?token=${encodeURIComponent(token)}`,
    expiresAt: new Date(Date.now() + ttl * 1000),
  };
}

/** The link's claim, if it is genuine, unexpired and for this file. */
export function verifyLink(token: string, storedFileId: string): LinkClaim | null {
  try {
    const claim = jwt.verify(token, SECRET) as Partial<LinkClaim>;
    if (typeof claim.sub !== "string" || claim.file !== storedFileId) return null;
    return { sub: claim.sub, file: claim.file, dl: claim.dl === true };
  } catch {
    return null;
  }
}

/** Why this person may not open the book's e-book, or null if they may. */
export function refusal(book: Book, user: User | null, download: boolean): string | null {
  if (!user || user.deletedAt || user.inactiveAt) return "Sign in to read this book";
  if (book.deletedAt || book.format === "PHYSICAL") return "This e-book is no longer available";
  if (download && book.ebookAccess !== "DOWNLOAD") return "This e-book can be read in the app only";
  return null;
}

/** What is printed on a reader's copy: their name and ID number, and the institution. */
export async function stampFor(db: Db, user: User): Promise<Stamp> {
  const institution = await getInstitution(db);
  const name = `${user.firstName} ${user.lastName}`.trim();
  const id = user.matricule ?? user.email ?? user.id;
  const owner = institution.name || "Libroware";
  return {
    mark: `${name} · ${id}`,
    footer:
      institution.defaultLanguage === "fr"
        ? `${owner} · exemplaire de ${name} (${id})`
        : `${owner} · copy for ${name} (${id})`,
  };
}

/** The formats a reader's copy can be made of, by stored type, and the copy's extension. */
const STAMPERS: Record<string, { stamp: (bytes: Buffer, stamp: Stamp) => Promise<Uint8Array>; ext: string }> = {
  "application/pdf": { stamp: stampPdf, ext: "pdf" },
  [EPUB_MIME]: { stamp: stampEpub, ext: "epub" },
};

export const canStamp = (mime: string): boolean => mime in STAMPERS;

const CACHE = path.join(config.storageRoot, "cache", "stamped");
const DAY = 86_400_000;
const inflight = new Map<string, Promise<void>>();

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/**
 * The reader's stamped copy of a PDF or EPUB, made on first use. The name of the
 * copy covers the file and the stamp, so a reader whose name changes gets a
 * new copy rather than one with the old name.
 */
export async function stampedCopy(
  db: Db,
  file: StoredFile,
  user: User,
): Promise<{ path: string; size: number; etag: string }> {
  const stamper = STAMPERS[file.mime];
  if (!stamper) throw new Error(`No stamped copy for ${file.mime}`);
  const stamp = await stampFor(db, user);
  const tag = createHash("sha256").update(`${file.sha256}|${stamp.mark}|${stamp.footer}`).digest("hex").slice(0, 20);
  const target = path.join(CACHE, file.id, `${user.id}-${tag}.${stamper.ext}`);

  const ready = async () => {
    const info = await stat(target);
    // Marks it as read, for the sweep; once a day is enough.
    if (Date.now() - info.mtimeMs > DAY) await utimes(target, new Date(), new Date()).catch(() => undefined);
    return { path: target, size: info.size, etag: `"${tag}"` };
  };
  try {
    return await ready();
  } catch {
    // Not made yet.
  }

  let job = inflight.get(target);
  if (!job) {
    job = (async () => {
      const source = await readAll(await driverFor(file.driver).getStream(file.key));
      const stamped = await stamper.stamp(source, stamp);
      await mkdir(path.dirname(target), { recursive: true });
      const temp = `${target}.${randomBytes(6).toString("hex")}.part`;
      await writeFile(temp, stamped);
      await rename(temp, target);
    })().finally(() => inflight.delete(target));
    inflight.set(target, job);
  }
  await job;
  return ready();
}

/** After a file is removed: its readers' copies go too. */
export async function forgetStampedCopies(storedFileId: string): Promise<void> {
  await rm(path.join(CACHE, storedFileId), { recursive: true, force: true });
}

async function folders(): Promise<string[]> {
  try {
    return await readdir(CACHE);
  } catch {
    return [];
  }
}

/** After an account is deleted for good: no copy keeps their name on disk. */
export async function forgetReaderCopies(userId: string): Promise<void> {
  for (const folder of await folders()) {
    const files = await readdir(path.join(CACHE, folder)).catch(() => [] as string[]);
    for (const name of files) {
      if (name.startsWith(`${userId}-`)) await rm(path.join(CACHE, folder, name), { force: true });
    }
  }
}

/** Copies nobody has read for 30 days. */
export async function sweepStampedCopies(): Promise<number> {
  let removed = 0;
  for (const folder of await folders()) {
    const dir = path.join(CACHE, folder);
    const files = await readdir(dir).catch(() => [] as string[]);
    for (const name of files) {
      const info = await stat(path.join(dir, name)).catch(() => null);
      if (info && Date.now() - info.mtimeMs > 30 * DAY) {
        await rm(path.join(dir, name), { force: true });
        removed++;
      }
    }
  }
  return removed;
}
