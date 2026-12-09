/**
 * POST /uploads/ebooks/<book id>: library staff add an e-book file to a book.
 * (The web app calls it as /api/uploads/..., which nginx and Vite map here.)
 *
 * Plain multipart rather than GraphQL: a 200 MB book as a base64 string in a
 * JSON body would be held in memory several times over. The upload streams
 * to a temporary file under STORAGE_ROOT/tmp, is checked there, then stored
 * through the institution's storage driver; the temporary file is removed
 * whatever happens.
 *
 * The uploaded file's name is kept for staff to recognise, never used in a
 * path. Its type is decided by its contents, not by the name or the header.
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { type NextFunction, type Request, type Response, Router } from "express";
import multer from "multer";
import { tokenFromRequest, verifySessionToken } from "../../auth.js";
import { config } from "../../config.js";
import { auditContext, type Db } from "../../db.js";
import { isStaff } from "../../graphql/context.js";
import type { ChangeSet } from "../live.js";
import { accountRole } from "../session.js";
import { deleteFile, saveFile } from "../storage/files.js";
import { EPUB_MIME, EpubRejected, inspectEpub, looksLikeZip, NotAnEpub } from "./epub.js";
import { inspectPdf, looksLikePdf, PdfRejected } from "./pdf.js";

export const MAX_EBOOK_BYTES = 200 * 1024 * 1024;
/** Volumes of one book; more is a sign of the wrong book being picked. */
export const MAX_FILES_PER_BOOK = 20;

const fail = (res: Response, status: number, error: string) => {
  res.status(status).json({ error });
};

/** Signed in as a librarian or an admin whose account still exists. */
function staffOnly(db: Db) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const viewer = verifySessionToken(tokenFromRequest(req));
    if (!viewer) return fail(res, 401, "Sign in again to upload files.");
    const role = await accountRole(db, viewer.userId);
    if (!role) return fail(res, 401, "Sign in again to upload files.");
    if (!isStaff(role)) return fail(res, 403, "Only library staff can add e-books.");
    res.locals.userId = viewer.userId;
    next();
  };
}

/** Browsers send the name as UTF-8; busboy reads it as Latin-1. */
function uploadedName(raw: string): string {
  const name = Buffer.from(raw, "latin1").toString("utf8");
  return (name.includes("�") ? raw : name).replace(/\p{Cc}/gu, "").trim().slice(0, 255);
}

export function ebookUploads(db: Db): Router {
  const router = Router();
  const tmpDir = path.join(config.storageRoot, "tmp");
  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, done) => {
        mkdir(tmpDir, { recursive: true }).then(
          () => done(null, tmpDir),
          (err: Error) => done(err, tmpDir),
        );
      },
      filename: (_req, _file, done) => done(null, `upload-${randomUUID()}.part`),
    }),
    limits: { fileSize: MAX_EBOOK_BYTES, files: 1, fields: 4, fieldSize: 1_000 },
  });

  router.post("/ebooks/:bookId", staffOnly(db), upload.single("file"), async (req: Request, res: Response, next) => {
    const temp = req.file?.path;
    try {
      // Multer's streams lose the request's async context: carry it back in,
      // with the request's live-update changes (see requestScope in index.ts).
      const changes = res.locals.changes as ChangeSet | undefined;
      await auditContext.run({ userId: res.locals.userId as string, changes }, async () => {
        if (!req.file || !temp) return fail(res, 400, "Choose a file to upload.");
        const book = await db.book.findUnique({ where: { id: req.params.bookId ?? "" } });
        if (!book || book.deletedAt) return fail(res, 404, "Book not found.");
        if (book.format === "PHYSICAL") return fail(res, 400, "Set the book's format to e-book first.");
        if ((await db.ebookFile.count({ where: { bookId: book.id } })) >= MAX_FILES_PER_BOOK) {
          return fail(res, 400, `A book can have ${MAX_FILES_PER_BOOK} e-book files at most.`);
        }

        const bytes = await readFile(temp);
        const notEbook = "Upload a PDF or EPUB file.";
        let format: "PDF" | "EPUB";
        let pageCount: number | null = null;
        try {
          if (looksLikePdf(bytes)) {
            format = "PDF";
            ({ pageCount } = await inspectPdf(bytes));
          } else if (looksLikeZip(bytes)) {
            format = "EPUB";
            await inspectEpub(bytes);
          } else {
            return fail(res, 415, notEbook);
          }
        } catch (err) {
          if (err instanceof NotAnEpub) return fail(res, 415, notEbook);
          if (err instanceof PdfRejected || err instanceof EpubRejected) return fail(res, 422, err.message);
          throw err;
        }

        const label = typeof req.body?.label === "string" ? req.body.label.trim().slice(0, 120) || null : null;
        const mime = format === "PDF" ? "application/pdf" : EPUB_MIME;
        const stored = await saveFile(db, "EBOOK", bytes, mime);
        try {
          const entry = await db.ebookFile.create({
            data: {
              bookId: book.id,
              fileId: stored.id,
              format,
              label,
              fileName: uploadedName(req.file.originalname) || (format === "PDF" ? "book.pdf" : "book.epub"),
              pageCount,
            },
          });
          res.status(201).json({ id: entry.id, format, pageCount, size: stored.size });
        } catch (err) {
          await deleteFile(db, stored.id);
          throw err;
        }
      });
    } catch (err) {
      next(err);
    } finally {
      if (temp) await rm(temp, { force: true });
    }
  });

  // Upload failures are the client's to fix: say so instead of a bare 500.
  router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") return fail(res, 413, `The file is larger than ${MAX_EBOOK_BYTES / 1024 / 1024} MB.`);
      return fail(res, 400, `Upload refused (${err.code}).`);
    }
    if (err instanceof Error && /Malformed|Unexpected end of form|Missing Content-Type|Unsupported content type/.test(err.message)) {
      return fail(res, 400, "The upload was cut short or malformed. Try again.");
    }
    next(err);
  });

  return router;
}
