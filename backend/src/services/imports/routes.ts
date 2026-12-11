/**
 * The import centre's files (admins only). The web app calls them as
 * /api/imports/..., which nginx and Vite map here.
 *
 *   POST /imports/members              a list of members to import: read, columns mapped as best they can be
 *   POST /imports/books                a list of books (the catalogue), the same way
 *   GET  /imports/<id>/report          what became of each row       (?format=xlsx|csv&lang=en|fr)
 *   GET  /imports/<id>/credentials     the first passwords given, still unused   (same)
 *
 * Everything else (mapping, checking, running) goes through GraphQL.
 */

import { type NextFunction, type Request, type Response, Router } from "express";
import multer from "multer";
import * as XLSX from "xlsx";
import type { ImportKind, MemberCategory } from "@prisma/client";
import { tokenFromRequest, verifySessionToken } from "../../auth.js";
import { auditContext, type Db } from "../../db.js";
import { accountRole } from "../session.js";
import { KINDS } from "./kinds.js";
import { guessHeaderRow, largestSheet, MAX_IMPORT_BYTES, readList, table, UnreadableList } from "./read.js";
import type { ReportEntry, Result } from "./run.js";
import { openCredentials } from "./secrets.js";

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
    validUntil: "Works until", title: "Title", isbn: "ISBN", authors: "Authors",
    results: { CREATED: "Added", UPDATED: "Updated", UNCHANGED: "Already up to date", EXCLUDED: "Left out", FAILED: "Not imported" },
    categories: { STUDENT: "Student", TEACHER: "Teacher", STAFF: "Staff", VISITOR: "Visitor" },
  },
  fr: {
    line: "Ligne", name: "Nom", lastName: "Nom", firstName: "Prénom", matricule: "Matricule",
    email: "E-mail", result: "Résultat", details: "Détails", category: "Catégorie", password: "Mot de passe",
    validUntil: "Valable jusqu'au", title: "Titre", isbn: "ISBN", authors: "Auteurs",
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
    const rules = KINDS[kind];
    try {
      if (!req.file) return fail(res, 400, "Choose a file to import.");
      let sheets;
      try {
        sheets = readList(req.file.buffer);
      } catch (err) {
        if (err instanceof UnreadableList) return fail(res, 422, err.message);
        throw err;
      }
      const sheet = largestSheet(sheets);
      const headerRow = guessHeaderRow(sheets[sheet]!.rows, rules.looksLikeHeading);
      let found;
      try {
        found = table(sheets[sheet]!, headerRow);
      } catch (err) {
        if (err instanceof UnreadableList) return fail(res, 422, err.message);
        throw err;
      }
      const mapping = rules.suggestMapping(found.headers, await columnMemory(db, kind));
      const userId = res.locals.userId as string;
      const job = await auditContext.run({ userId }, () =>
        db.importJob.create({
          data: {
            kind,
            fileName: uploadedName(req.file!.originalname) || "list",
            source: new Uint8Array(req.file!.buffer),
            sheetNames: sheets.map((s) => s.name),
            sheet,
            headerRow,
            headers: found.headers,
            rows: found.rows,
            lines: found.lines,
            excluded: [],
            mapping,
            options: { ...rules.defaultOptions },
            total: found.rows.length,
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
        job.kind === "BOOKS"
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
      if (err.code === "LIMIT_FILE_SIZE") return fail(res, 413, "The file is larger than 10 MB.");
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
