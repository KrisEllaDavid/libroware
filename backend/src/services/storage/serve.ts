/**
 * GET /files/<id>: a stored file's bytes, from whichever driver holds them.
 *
 * Covers, photos and the logo are public on the institution's network, as
 * they were before; the ids are random and new for every upload. Responses
 * are cached for a year (`immutable`): a file's bytes never change under its
 * id.
 *
 * E-books need a link from `openEbook` (?token=), are checked again on every
 * request, are never cached, and come as the reader's stamped copy when the
 * book is stamped (services/ebooks/access.ts).
 *
 * Range requests are answered either way, so a large book opens at the page
 * wanted without the whole file being sent first.
 */

import { createReadStream } from "node:fs";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { NextFunction, Request, Response } from "express";
import type { StoredFile } from "@prisma/client";
import type { Db } from "../../db.js";
import { canStamp, refusal, stampedCopy, verifyLink } from "../ebooks/access.js";
import { EPUB_MIME } from "../ebooks/epub.js";
import { type ByteRange, driverFor, MissingFileError } from "./drivers.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One byte range from a Range header (RFC 9110 §14.1.2). Null serves the
 * whole file: no header, a malformed one, or several ranges (which a server
 * may answer whole). "unsatisfiable" starts past the end.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | null | "unsatisfiable" {
  const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!match || (!match[1] && !match[2])) return null;
  const [, first, last] = match;

  if (!first) {
    // "bytes=-500": the last 500 bytes.
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(size - suffix, 0), end: size - 1 };
  }
  const start = Number(first);
  if (start >= size) return "unsatisfiable";
  const end = last ? Number(last) : size - 1;
  if (end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}

/** What to send, wherever the bytes come from. */
interface Source {
  mime: string;
  size: number;
  etag: string;
  cacheControl: string;
  disposition: string;
  /** Rejects with MissingFileError if the bytes are gone. */
  open(range?: ByteRange): Promise<Readable>;
}

async function send(req: Request, res: Response, source: Source, what: string): Promise<void> {
  res.set({
    "Content-Type": source.mime,
    ETag: source.etag,
    "Cache-Control": source.cacheControl,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": source.disposition,
  });
  // Evaluated here rather than with req.fresh, which answers in full to any
  // request carrying Cache-Control: no-cache (as fetch() adds to conditional ones).
  const ifNoneMatch = req.get("if-none-match");
  if (ifNoneMatch?.split(",").some((tag) => ["*", source.etag].includes(tag.trim().replace(/^W\//, "")))) {
    res.status(304).end();
    return;
  }

  // If-Range: the range only applies to the version the client already has.
  const ifRange = req.get("if-range");
  const range = ifRange && ifRange !== source.etag ? null : parseRange(req.get("range"), source.size);
  if (range === "unsatisfiable") {
    res.status(416).set("Content-Range", `bytes */${source.size}`).end();
    return;
  }

  let stream: Readable;
  try {
    stream = await source.open(range ?? undefined);
  } catch (err) {
    if (!(err instanceof MissingFileError)) throw err;
    console.error(`[storage] ${what} has a row but no bytes`);
    res.status(404).type("text/plain").send("Not found");
    return;
  }

  if (range) res.status(206).set("Content-Range", `bytes ${range.start}-${range.end}/${source.size}`);
  res.set("Content-Length", String(range ? range.end - range.start + 1 : source.size));
  if (req.method === "HEAD") {
    stream.destroy();
    res.end();
    return;
  }
  // A reader closing the page mid-transfer is normal, not an error.
  await pipeline(stream, res).catch(() => undefined);
}

const fromDriver = (file: StoredFile) => (range?: ByteRange) => driverFor(file.driver).getStream(file.key, range);

/** "Things Fall Apart - Volume 2.pdf", safe in a header and on any file system. */
function downloadName(title: string, label: string | null, mime: string): string {
  const base = `${title}${label ? ` - ${label}` : ""}`
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 150);
  return `${base || "ebook"}.${mime === EPUB_MIME ? "epub" : "pdf"}`;
}

function disposition(download: boolean, name: string): string {
  if (!download) return "inline";
  const ascii = name.normalize("NFD").replace(/[^\x20-\x7e]/g, "").replace(/"/g, "");
  return `attachment; filename="${ascii || "ebook"}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

async function sendEbook(db: Db, req: Request, res: Response, file: StoredFile): Promise<void> {
  const token = typeof req.query.token === "string" ? req.query.token : "";
  const claim = verifyLink(token, file.id);
  if (!claim) {
    res.status(403).type("text/plain").send("This link has expired. Open the book again.");
    return;
  }
  const [entry, user] = await Promise.all([
    db.ebookFile.findUnique({ where: { fileId: file.id }, include: { book: true } }),
    db.user.findUnique({ where: { id: claim.sub } }),
  ]);
  const refused = entry ? refusal(entry.book, user, claim.dl) : "This e-book is no longer available";
  if (refused || !entry || !user) {
    res.status(403).type("text/plain").send(refused ?? "Not allowed");
    return;
  }

  const common = {
    mime: file.mime,
    cacheControl: "private, no-store",
    disposition: disposition(claim.dl, downloadName(entry.book.title, entry.label, file.mime)),
  };
  if (entry.book.watermark && canStamp(file.mime)) {
    const copy = await stampedCopy(db, file, user);
    await send(
      req,
      res,
      { ...common, size: copy.size, etag: copy.etag, open: async (range) => createReadStream(copy.path, range ?? {}) },
      `stamped copy ${copy.path}`,
    );
    return;
  }
  await send(req, res, { ...common, size: file.size, etag: `"${file.sha256}"`, open: fromDriver(file) }, `EBOOK ${file.id}`);
}

export function fileRoute(db: Db) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = req.params.id ?? "";
      const file = UUID.test(id) ? await db.storedFile.findUnique({ where: { id } }) : null;
      if (!file) {
        res.status(404).type("text/plain").send("Not found");
        return;
      }
      if (file.kind === "EBOOK") {
        await sendEbook(db, req, res, file);
        return;
      }
      await send(
        req,
        res,
        {
          mime: file.mime,
          size: file.size,
          etag: `"${file.sha256}"`,
          cacheControl: "public, max-age=31536000, immutable",
          disposition: "inline",
          open: fromDriver(file),
        },
        `${file.kind} ${file.id} (${file.driver} ${file.key})`,
      );
    } catch (err) {
      next(err);
    }
  };
}
