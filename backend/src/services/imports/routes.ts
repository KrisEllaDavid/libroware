/**
 * The import centre's files (admins only). The web app calls them as
 * /api/imports/..., which nginx and Vite map here.
 *
 *   POST /imports/members              a list of members to import: read, columns mapped as best they can be
 *   POST /imports/books                a list of books (the catalogue), the same way
 *   POST /imports/ebooks               a ZIP of e-books ("archive"), with its list ("list") unless the ZIP
 *                                      holds it; without one, a list is made from the files ("lang")
 *   GET  /imports/ebooks/room          whether the server has room for a ZIP of ?size= bytes
 *   GET  /imports/<id>/list            the list as it stands, corrections made   (?format=xlsx|csv&lang=en|fr)
 *   POST /imports/<id>/list            another list for an e-books import not yet run
 *   GET  /imports/<id>/report          what became of each row       (same)
 *   GET  /imports/<id>/credentials     the first passwords given, still unused   (same)
 *
 * Everything else (mapping, checking, running) goes through GraphQL.
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { type NextFunction, type Request, type Response, Router } from "express";
import multer from "multer";
import * as XLSX from "xlsx";
import type { ImportKind, MemberCategory, Prisma } from "@prisma/client";
import { tokenFromRequest, verifySessionToken } from "../../auth.js";
import { config } from "../../config.js";
import { auditContext, type Db } from "../../db.js";
import { accountRole } from "../session.js";
import { freeSpace, keepArchive, MAX_ARCHIVE_BYTES, roomNeeded } from "./archive.js";
import { DEFAULT_EBOOK_OPTIONS, listFromFiles } from "./ebooks.js";
import { KINDS } from "./kinds.js";
import { guessHeaderRow, largestSheet, MAX_IMPORT_BYTES, MAX_ROWS, readList, table, UnreadableList } from "./read.js";
import type { ReportEntry, Result } from "./run.js";
import { openCredentials } from "./secrets.js";
import { baseName, isEbookName, isListName, readZipDirectory, readZipEntry, ZipProblem } from "./zip.js";

const fail = (res: Response, status: number, error: string) => {
  res.status(status).json({ error });
};

/** Signed in as an admin whose account is still active. */
function adminOnly(db: Db) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const viewer = verifySessionToken(tokenFromRequest(req));
    const role = viewer ? await accountRole(db, viewer.userId) : null;
    if (!viewer || !role) return fail(res, 401, "Sign in again.");
    if (role !== "ADMIN") return fail(res, 403, "Only admins can import lists.");
    res.locals.userId = viewer.userId;
    next();
  };
}

/** Browsers send the name as UTF-8; busboy reads it as Latin-1. */
function uploadedName(raw: string): string {
  const name = Buffer.from(raw, "latin1").toString("utf8");
  return (name.includes("�") ? raw : name).replace(/\p{Cc}/gu, "").trim().slice(0, 255);
}

/** A list read into an import: its sheets, where the headings are, its rows, and a field for each column. */
async function readListInto(db: Db, kind: ImportKind, bytes: Uint8Array) {
  const rules = KINDS[kind];
  const sheets = readList(bytes);
  const sheet = largestSheet(sheets);
  const headerRow = guessHeaderRow(sheets[sheet]!.rows, rules.looksLikeHeading);
  const found = table(sheets[sheet]!, headerRow);
  return {
    sheetNames: sheets.map((s) => s.name),
    sheet,
    headerRow,
    headers: found.headers,
    rows: found.rows,
    lines: found.lines,
    mapping: rules.suggestMapping(found.headers, await columnMemory(db, kind)),
  };
}

const gigabytes = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/** The column headings remembered from earlier imports of this kind. */
export async function columnMemory(db: Db, kind: ImportKind): Promise<Map<string, string>> {
  const rows = await db.importColumn.findMany({ where: { kind } });
  return new Map(rows.map((r) => [r.heading, r.field]));
}

// ── Downloads ────────────────────────────────────────────────────────────────

type Lang = "en" | "fr";

const WORDS = {
  en: {
    line: "Line", name: "Name", lastName: "Last name", firstName: "First name", matricule: "Matricule",
    email: "Email", result: "Result", details: "Details", category: "Category", password: "Password",
    validUntil: "Works until", title: "Title", isbn: "ISBN", authors: "Authors", file: "File",
    list: "list", ebooks: "E-books",
    results: { CREATED: "Added", UPDATED: "Updated", UNCHANGED: "Already up to date", EXCLUDED: "Left out", FAILED: "Not imported" },
    categories: { STUDENT: "Student", TEACHER: "Teacher", STAFF: "Staff", VISITOR: "Visitor" },
  },
  fr: {
    line: "Ligne", name: "Nom", lastName: "Nom", firstName: "Prénom", matricule: "Matricule",
    email: "E-mail", result: "Résultat", details: "Détails", category: "Catégorie", password: "Mot de passe",
    validUntil: "Valable jusqu'au", title: "Titre", isbn: "ISBN", authors: "Auteurs", file: "Fichier",
    list: "liste", ebooks: "Livres numériques",
    results: { CREATED: "Ajouté", UPDATED: "Mis à jour", UNCHANGED: "Déjà à jour", EXCLUDED: "Écarté", FAILED: "Non importé" },
    categories: { STUDENT: "Étudiant", TEACHER: "Enseignant", STAFF: "Personnel", VISITOR: "Visiteur" },
  },
} satisfies Record<Lang, unknown>;

/** Why a row failed, in French; the English is stored with the report. */
const REASONS_FR: Record<string, string> = {
  MATRICULE_INVALID: "Un matricule ne contient que des lettres, des chiffres et . _ / -, 40 caractères au plus.",
  EMAIL_INVALID: "Ce n'est pas une adresse e-mail.",
  DUPLICATE_IN_LIST: "Figure aussi sur une autre ligne de la liste.",
  EMAIL_TAKEN: "Cet e-mail appartient à quelqu'un d'autre.",
  IN_RECYCLE_BIN: "Cette personne est dans la corbeille : restaurez-la d'abord.",
  STAFF_ACCOUNT: "C'est un compte du personnel de la bibliothèque : les imports ne le modifient pas.",
  NAME_MISSING: "Le nom ou le prénom manque.",
  NAME_TOO_LONG: "Le nom est trop long (100 caractères au plus).",
  SIGN_IN_MISSING: "Pas de matricule ni d'e-mail pour se connecter.",
  STUDENT_MATRICULE_MISSING: "Un étudiant doit avoir un matricule.",
  PASSWORD_PART_MISSING: "La règle de mot de passe demande une valeur que cette ligne n'a pas.",
  PASSWORD_TOO_SHORT: "La règle de mot de passe donne moins de 8 caractères pour cette personne.",
  TAKEN_MEANWHILE: "Quelqu'un avec ce matricule ou cet e-mail a été ajouté pendant l'import.",
  // Books
  ISBN_MISSING: "Pas d'ISBN : les livres sont reconnus par leur ISBN.",
  ISBN_INVALID: "Ce n'est pas un ISBN : 10 ou 13 chiffres (le dernier des 10 peut être X).",
  COPIES_INVALID: "Ce n'est pas un nombre d'exemplaires.",
  ISBN_OTHER_TITLE: "Une autre ligne a cet ISBN avec un autre titre.",
  COPY_OF_ERROR: "Autre exemplaire d'une ligne qui ne peut pas être importée.",
  BOOK_IN_RECYCLE_BIN: "Ce livre est dans la corbeille : restaurez-le d'abord.",
  TITLE_MISSING: "Le titre manque : un nouveau livre en a besoin.",
  PUBLISHED_INVALID: "Ce n'est pas une année de publication.",
  PUBLISHED_MISSING: "L'année de publication manque : un nouveau livre en a besoin.",
  COPIES_ZERO: "Un livre imprimé a au moins un exemplaire.",
  COPIES_ON_LOAN: "Plus d'exemplaires sont prêtés ou demandés : la bibliothèque ne peut pas en avoir moins.",
  BOOK_TAKEN_MEANWHILE: "Un livre avec cet ISBN a été ajouté pendant l'import.",
  BOOK_CHANGED_MEANWHILE: "Le livre a changé pendant l'import (exemplaires prêtés, ou livre supprimé) : il n'a pas été mis à jour.",
  // E-books
  FILE_MISSING: "Pas de fichier indiqué : donnez le nom du fichier du livre dans le ZIP.",
  FILE_NOT_FOUND: "Le ZIP n'a pas de fichier de ce nom.",
  FILE_AMBIGUOUS: "Plusieurs fichiers du ZIP portent ce nom : indiquez aussi son dossier.",
  FILE_NOT_EBOOK: "Ce n'est pas un fichier PDF ou EPUB.",
  FILE_LOCKED: "Ce fichier est protégé par un mot de passe dans le ZIP.",
  FILE_COMPRESSION: "Ce fichier est compressé d'une façon qui ne peut pas être lue : refaites le ZIP avec Windows, ou avec 7-Zip en Deflate.",
  FILE_TOO_LARGE: "Ce fichier dépasse 200 Mo.",
  FILE_DAMAGED: "Ce fichier est endommagé dans le ZIP.",
  FILE_IN_OTHER_ROW: "Une autre ligne de la liste indique ce fichier.",
  FILE_PROTECTED: "Ce livre est verrouillé (mot de passe ou DRM de l'éditeur) : il ne peut pas être lu dans l'application. Importez une copie sans verrou.",
  FILE_UNREADABLE: "Ce livre ne peut pas être lu : le fichier est peut-être endommagé.",
  TOO_MANY_FILES: "Un livre peut avoir 20 fichiers numériques au plus.",
  BOOK_OF_ERROR: "La ligne qui décrit ce livre ne peut pas être importée.",
};

function sendTable(res: Response, rows: (string | number | null)[][], name: string, format: string, lang: Lang) {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  const date = new Date().toISOString().slice(0, 10);
  res.set("Cache-Control", "no-store");
  if (format === "csv") {
    // Excel set to French reads semicolons; the BOM tells it the text is UTF-8.
    const csv = XLSX.utils.sheet_to_csv(sheet, { FS: lang === "fr" ? ";" : ",", blankrows: false });
    res
      .type("text/csv; charset=utf-8")
      .attachment(`${name}-${date}.csv`)
      .send(`﻿${csv}`);
    return;
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, name.slice(0, 31));
  const bytes = XLSX.write(book, { type: "buffer", bookType: "xlsx", compression: true }) as Buffer;
  res
    .type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    .attachment(`${name}-${date}.xlsx`)
    .send(bytes);
}

const langOf = (req: Request): Lang => (req.query.lang === "fr" ? "fr" : "en");
const formatOf = (req: Request) => (req.query.format === "csv" ? "csv" : "xlsx");

export function importRoutes(db: Db): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_IMPORT_BYTES, files: 1, fields: 2, fieldSize: 200 },
  });

  const receive = (kind: ImportKind) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.file) return fail(res, 400, "Choose a file to import.");
      let list;
      try {
        list = await readListInto(db, kind, req.file.buffer);
      } catch (err) {
        if (err instanceof UnreadableList) return fail(res, 422, err.message);
        throw err;
      }
      const userId = res.locals.userId as string;
      const job = await auditContext.run({ userId }, () =>
        db.importJob.create({
          data: {
            kind,
            fileName: uploadedName(req.file!.originalname) || "list",
            source: new Uint8Array(req.file!.buffer),
            ...list,
            excluded: [],
            options: { ...KINDS[kind].defaultOptions },
            total: list.rows.length,
            createdById: userId,
          },
          select: { id: true },
        }),
      );
      res.status(201).json({ id: job.id });
    } catch (err) {
      next(err);
    }
  };
  router.post("/members", adminOnly(db), upload.single("file"), receive("MEMBERS"));
  router.post("/books", adminOnly(db), upload.single("file"), receive("BOOKS"));

  // ── E-books in bulk ──

  const tmpDir = path.join(config.storageRoot, "tmp");
  const archiveUpload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, done) => {
        mkdir(tmpDir, { recursive: true }).then(
          () => done(null, tmpDir),
          (err: Error) => done(err, tmpDir),
        );
      },
      filename: (_req, _file, done) => done(null, `upload-${randomUUID()}.part`),
    }),
    limits: { fileSize: MAX_ARCHIVE_BYTES, files: 2, fields: 3, fieldSize: 200 },
  });

  /** Whether the disk can take a ZIP of this size and the books in it; null when it will not say. */
  const room = async (bytes: number) => {
    const free = await freeSpace();
    return { free, enough: free === null || free >= roomNeeded(bytes) };
  };
  const tooBig = `The ZIP is larger than ${MAX_ARCHIVE_BYTES / 1024 ** 3} GB. Split it into several.`;
  const noRoom = (free: number, bytes: number) =>
    `The server has ${gigabytes(free)} free; this ZIP needs about ${gigabytes(roomNeeded(bytes))} (the ZIP, then the books taken out of it). Free some space or split the ZIP.`;

  router.get("/ebooks/room", adminOnly(db), async (req: Request, res: Response, next) => {
    try {
      const size = Math.max(0, Number(req.query.size) || 0);
      if (size > MAX_ARCHIVE_BYTES) return res.json({ enough: false, free: null, error: tooBig });
      const { free, enough } = await room(size);
      res.set("Cache-Control", "no-store").json({ enough, free, error: enough || free === null ? null : noRoom(free, size) });
    } catch (err) {
      next(err);
    }
  });

  const checkRoom = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const length = Number(req.headers["content-length"]) || 0;
      if (length > MAX_ARCHIVE_BYTES + MAX_IMPORT_BYTES + 64 * 1024) return fail(res, 413, tooBig);
      const { free, enough } = await room(length);
      if (!enough && free !== null) return fail(res, 507, noRoom(free, length));
      next();
    } catch (err) {
      next(err);
    }
  };

  router.post(
    "/ebooks",
    adminOnly(db),
    checkRoom,
    archiveUpload.fields([
      { name: "archive", maxCount: 1 },
      { name: "list", maxCount: 1 },
    ]),
    async (req: Request, res: Response, next: NextFunction) => {
      const files = req.files as Record<string, Express.Multer.File[] | undefined> | undefined;
      const zip = files?.archive?.[0];
      const sent = files?.list?.[0];
      try {
        if (!zip) return fail(res, 400, "Choose the ZIP of e-book files.");
        const lang = req.body?.lang === "fr" ? "fr" : "en";
        let entries;
        try {
          entries = await readZipDirectory(zip.path);
        } catch (err) {
          if (err instanceof ZipProblem) return fail(res, 422, err.message);
          throw err;
        }
        const ebooks = entries.filter((e) => isEbookName(e.name)).length;
        if (!ebooks) return fail(res, 422, "This ZIP has no PDF or EPUB files.");
        if (ebooks > MAX_ROWS) return fail(res, 422, `A ZIP can hold ${MAX_ROWS.toLocaleString("en")} e-books at most. Split it into several.`);

        // The list: sent beside the ZIP, else the one inside it, else made from the files.
        let bytes: Buffer | null = null;
        let listName: string | null = null;
        if (sent) {
          if (sent.size > MAX_IMPORT_BYTES) return fail(res, 413, "The list is larger than 10 MB.");
          bytes = await readFile(sent.path);
          listName = uploadedName(sent.originalname) || "list";
        } else {
          const inside = entries.filter((e) => isListName(e.name));
          if (inside.length > 1) {
            const names = inside.slice(0, 3).map((e) => baseName(e.name)).join(", ");
            return fail(res, 422, `The ZIP holds several lists (${names}): add the one to use beside the ZIP.`);
          }
          if (inside.length === 1) {
            try {
              bytes = await readZipEntry(zip.path, inside[0]!, MAX_IMPORT_BYTES);
            } catch (err) {
              if (err instanceof ZipProblem) return fail(res, 422, `The list in the ZIP cannot be read: ${err.message}`);
              throw err;
            }
            listName = baseName(inside[0]!.name);
          }
        }

        let list;
        if (bytes) {
          try {
            list = { ...(await readListInto(db, "EBOOKS", bytes)), source: new Uint8Array(bytes) };
          } catch (err) {
            if (err instanceof UnreadableList) return fail(res, 422, err.message);
            throw err;
          }
        } else {
          const made = await listFromFiles(zip.path, entries, lang);
          const sheetName = WORDS[lang].ebooks;
          const book = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([made.headers, ...made.rows]), sheetName);
          list = {
            source: new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx", compression: true }) as Buffer),
            sheetNames: [sheetName],
            sheet: 0,
            headerRow: 0,
            headers: made.headers,
            rows: made.rows,
            lines: made.rows.map((_, i) => i + 2),
            mapping: made.mapping,
          };
        }

        const userId = res.locals.userId as string;
        const id = randomUUID();
        // The job first, then its ZIP: the sweep removes ZIPs without one.
        await auditContext.run({ userId }, () =>
          db.importJob.create({
            data: {
              id,
              kind: "EBOOKS",
              fileName: uploadedName(zip.originalname) || "ebooks.zip",
              listName,
              ...list,
              excluded: [],
              options: { ...DEFAULT_EBOOK_OPTIONS },
              total: list.rows.length,
              createdById: userId,
            },
            select: { id: true },
          }),
        );
        try {
          await keepArchive(zip.path, id);
        } catch (err) {
          await db.importJob.delete({ where: { id } }).catch(() => {});
          throw err;
        }
        res.status(201).json({ id });
      } catch (err) {
        next(err);
      } finally {
        for (const file of [zip, sent]) if (file) await rm(file.path, { force: true });
      }
    },
  );

  router.get("/:id/list", adminOnly(db), async (req: Request, res: Response, next) => {
    try {
      const job = await db.importJob.findUnique({ where: { id: req.params.id ?? "" }, select: { headers: true, rows: true } });
      if (!job) return fail(res, 404, "Import not found.");
      const lang = langOf(req);
      sendTable(res, [job.headers as string[], ...(job.rows as string[][])], WORDS[lang].list, formatOf(req), lang);
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/list", adminOnly(db), upload.single("file"), async (req: Request, res: Response, next) => {
    try {
      const job = await db.importJob.findUnique({ where: { id: req.params.id ?? "" }, select: { id: true, kind: true, status: true } });
      if (!job) return fail(res, 404, "Import not found.");
      if (job.kind !== "EBOOKS") return fail(res, 400, "Only an e-books import takes another list.");
      if (job.status !== "DRAFT") return fail(res, 409, "This import has started: its list can no longer be changed.");
      if (!req.file) return fail(res, 400, "Choose a file to import.");
      let list;
      try {
        list = await readListInto(db, "EBOOKS", req.file.buffer);
      } catch (err) {
        if (err instanceof UnreadableList) return fail(res, 422, err.message);
        throw err;
      }
      await auditContext.run({ userId: res.locals.userId as string }, () =>
        db.importJob.update({
          where: { id: job.id },
          data: {
            ...list,
            mapping: list.mapping as Prisma.InputJsonValue,
            listName: uploadedName(req.file!.originalname) || "list",
            source: new Uint8Array(req.file!.buffer),
            excluded: [],
            total: list.rows.length,
          },
        }),
      );
      res.json({ id: job.id });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/report", adminOnly(db), async (req: Request, res: Response, next) => {
    try {
      const job = await db.importJob.findUnique({
        where: { id: req.params.id ?? "" },
        select: { report: true, lines: true, status: true, kind: true },
      });
      if (!job) return fail(res, 404, "Import not found.");
      const lang = langOf(req);
      const w = WORDS[lang];
      const entries = (job.report as ReportEntry[] | null) ?? [];
      const reason = (e: ReportEntry) => (e.code ? (lang === "fr" ? (REASONS_FR[e.code] ?? e.text ?? "") : (e.text ?? "")) : "");
      const line = (e: ReportEntry) => job.lines[e.index] ?? e.index + 1;
      const rows =
        job.kind === "EBOOKS"
          ? [
              [w.line, w.title, w.isbn, w.file, w.result, w.details],
              ...entries.map((e) => [line(e), e.name, e.isbn ?? null, e.file ?? null, w.results[e.result as Result], reason(e)]),
            ]
          : job.kind === "BOOKS"
          ? [
              [w.line, w.title, w.isbn, w.authors, w.result, w.details],
              ...entries.map((e) => [line(e), e.name, e.isbn ?? null, e.authors ?? null, w.results[e.result as Result], reason(e)]),
            ]
          : [
              [w.line, w.name, w.matricule, w.email, w.result, w.details],
              ...entries.map((e) => [line(e), e.name, e.matricule, e.email, w.results[e.result as Result], reason(e)]),
            ];
      sendTable(res, rows, lang === "fr" ? "rapport-import" : "import-report", formatOf(req), lang);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/credentials", adminOnly(db), async (req: Request, res: Response, next) => {
    try {
      const job = await db.importJob.findUnique({ where: { id: req.params.id ?? "" }, select: { credentials: true } });
      if (!job) return fail(res, 404, "Import not found.");
      const list = job.credentials ? openCredentials(job.credentials) : [];
      if (!list) return fail(res, 410, "These passwords can no longer be read: the server's secret has changed.");
      const lang = langOf(req);
      const w = WORDS[lang];
      const usable = await usableCredentials(db, list);
      const rows = [
        [w.lastName, w.firstName, w.matricule, w.email, w.category, w.password, w.validUntil],
        ...usable.map(({ member, password }) => [
          member.lastName,
          member.firstName,
          member.matricule,
          member.email,
          w.categories[member.category],
          password,
          member.passwordExpiresAt?.toISOString().slice(0, 10) ?? "",
        ]),
      ];
      sendTable(res, rows, lang === "fr" ? "premiers-mots-de-passe" : "first-passwords", formatOf(req), lang);
    } catch (err) {
      next(err);
    }
  });

  router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return fail(res, 413, err.field === "archive" ? `The ZIP is larger than ${MAX_ARCHIVE_BYTES / 1024 ** 3} GB. Split it into several.` : "The file is larger than 10 MB.");
      }
      return fail(res, 400, `Upload refused (${err.code}).`);
    }
    if (err instanceof Error && /Malformed|Unexpected end of form|Missing Content-Type|Unsupported content type/.test(err.message)) {
      return fail(res, 400, "The upload was cut short or malformed. Try again.");
    }
    next(err);
  });

  return router;
}

/**
 * The passwords that still work: their member has not changed theirs, has not
 * been deleted, and the password has not lapsed. In the list's order.
 */
export async function usableCredentials(db: Db, list: { memberId: string; index: number; password: string }[]) {
  const members = await db.user.findMany({
    where: {
      id: { in: list.map((c) => c.memberId) },
      deletedAt: null,
      requiresPasswordChange: true,
      OR: [{ passwordExpiresAt: null }, { passwordExpiresAt: { gt: new Date() } }],
    },
    select: {
      id: true, firstName: true, lastName: true, matricule: true, email: true, category: true,
      passwordExpiresAt: true, level: true, fieldOfStudy: true, department: true,
      unit: { select: { name: true } }, academicLevel: { select: { name: true } },
    },
  });
  const byId = new Map(members.map((m) => [m.id, m]));
  return list
    .map((c) => ({ ...c, member: byId.get(c.memberId) }))
    .filter((c): c is typeof c & { member: NonNullable<typeof c.member> & { category: MemberCategory } } => !!c.member);
}
