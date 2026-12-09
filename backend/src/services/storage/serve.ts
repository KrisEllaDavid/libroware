/**
 * GET /files/<id>: a stored file's bytes, from whichever driver holds them.
 *
 * Covers, photos and the logo are public on the institution's network, as
 * they were before; the ids are random and new for every upload. Responses
 * are cached for a year (`immutable`): a file's bytes never change under its
 * id. Range requests are answered, so large files can be read in pieces.
 */

import { pipeline } from "node:stream/promises";
import type { NextFunction, Request, Response } from "express";
import type { Db } from "../../db.js";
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

export function fileRoute(db: Db) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = req.params.id ?? "";
      const file = UUID.test(id) ? await db.storedFile.findUnique({ where: { id } }) : null;
      if (!file) {
        res.status(404).type("text/plain").send("Not found");
        return;
      }

      const etag = `"${file.sha256}"`;
      res.set({
        "Content-Type": file.mime,
        ETag: etag,
        "Cache-Control": "public, max-age=31536000, immutable",
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
      });
      // Evaluated here rather than with req.fresh, which answers in full to any
      // request carrying Cache-Control: no-cache (as fetch() adds to conditional ones).
      const ifNoneMatch = req.get("if-none-match");
      if (ifNoneMatch?.split(",").some((tag) => ["*", etag].includes(tag.trim().replace(/^W\//, "")))) {
        res.status(304).end();
        return;
      }

      // If-Range: the range only applies to the version the client already has.
      const ifRange = req.get("if-range");
      const range = ifRange && ifRange !== etag ? null : parseRange(req.get("range"), file.size);
      if (range === "unsatisfiable") {
        res.status(416).set("Content-Range", `bytes */${file.size}`).end();
        return;
      }

      let stream;
      try {
        stream = await driverFor(file.driver).getStream(file.key, range ?? undefined);
      } catch (err) {
        if (!(err instanceof MissingFileError)) throw err;
        console.error(`[storage] ${file.kind} ${file.id} has a row but no bytes (${file.driver} ${file.key})`);
        res.status(404).type("text/plain").send("Not found");
        return;
      }

      if (range) {
        res.status(206).set("Content-Range", `bytes ${range.start}-${range.end}/${file.size}`);
      }
      res.set("Content-Length", String(range ? range.end - range.start + 1 : file.size));
      if (req.method === "HEAD") {
        stream.destroy();
        res.end();
        return;
      }
      // A reader closing the page mid-transfer is normal, not an error.
      await pipeline(stream, res).catch(() => undefined);
    } catch (err) {
      next(err);
    }
  };
}
