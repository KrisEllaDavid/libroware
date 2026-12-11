/**
 * Importing e-books in bulk: a ZIP of PDF and EPUB files, and a list that
 * says which book each file is.
 *
 * The list names each file and the book's ISBN, and for a book the catalogue
 * does not have yet, its title and year (authors, categories, description if
 * known). It can come beside the ZIP or inside it; without one, a list is made
 * from the files (an EPUB's own title, authors, year and ISBN; an ISBN in a
 * file's name), to complete here or in a spreadsheet.
 *
 * Books are matched on ISBN as book lists are (books.ts). Rows with the same
 * ISBN are files of one book, its volumes: the first of them describes the
 * book. A book the catalogue has gets the file beside any it already has,
 * unless it has this one already; a printed book becomes print and e-book.
 *
 * Everything here only reads: `planEbooks` is the dry run the admin sees, and
 * the run (run.ts) follows the same plan. Whether a file really is a PDF or an
 * EPUB that can be read is only known when the run takes it out of the ZIP.
 */

import type { DbTx } from "../../db.js";
import { epubDetails } from "../ebooks/epub.js";
import { MAX_EBOOK_BYTES, MAX_FILES_PER_BOOK } from "../ebooks/upload.js";
import {
  BOOK_HEADING_NAMES,
  type BookMessage,
  type BookWrite,
  booksWithIsbns,
  catalogueNames,
  changesTo,
  fold,
  type Isbn,
  msg,
  newBookData,
  newBookProblems,
  noteNewNames,
  readBookCells,
  readIsbn,
  yearOf,
} from "./books.js";
import { type Headings, looksLikeHeadingOf, suggestFields } from "./headings.js";
import type { Outcome } from "./members.js";
import { baseName, isEbookName, isHidden, readZipEntry, unreadable, type ZipEntry } from "./zip.js";

// ── Fields ───────────────────────────────────────────────────────────────────

export const EBOOK_FIELDS = [
  "FILE",
  "ISBN",
  "TITLE",
  "SUBTITLE",
  "AUTHORS",
  "CATEGORIES",
  "PUBLISHED",
  "DESCRIPTION",
  "LABEL",
] as const;
export type EbookField = (typeof EBOOK_FIELDS)[number];
export const isEbookField = (v: unknown): v is EbookField => EBOOK_FIELDS.includes(v as EbookField);

const HEADINGS: Record<EbookField, string[]> = {
  FILE: [
    "fichier", "fichiers", "nom du fichier", "nom de fichier", "nom fichier", "noms des fichiers", "fichier pdf",
    "fichier epub", "chemin", "chemin du fichier", "file", "files", "file name", "filename", "file names", "path",
    "file path", "pdf", "epub", "ebook", "e book", "fichier numerique",
  ],
  ISBN: BOOK_HEADING_NAMES.ISBN,
  TITLE: BOOK_HEADING_NAMES.TITLE,
  SUBTITLE: BOOK_HEADING_NAMES.SUBTITLE,
  AUTHORS: BOOK_HEADING_NAMES.AUTHORS,
  CATEGORIES: BOOK_HEADING_NAMES.CATEGORIES,
  PUBLISHED: BOOK_HEADING_NAMES.PUBLISHED,
  DESCRIPTION: BOOK_HEADING_NAMES.DESCRIPTION,
  LABEL: ["volume", "volumes", "tome", "tomes", "vol", "partie", "part", "label", "libelle", "numero de volume", "n volume"],
};

const EBOOK_HEADINGS: Headings<EbookField> = { fields: EBOOK_FIELDS, names: HEADINGS };

export const looksLikeEbookHeading = looksLikeHeadingOf(EBOOK_HEADINGS);

export const suggestEbookMapping = (headers: string[], memory: Map<string, string>): (EbookField | null)[] =>
  suggestFields(EBOOK_HEADINGS, headers, memory);

// ── Options ──────────────────────────────────────────────────────────────────

/** For books that get their first e-book file from the import; others keep theirs. */
export interface EbookImportOptions {
  access: "ONLINE" | "DOWNLOAD";
  watermark: boolean;
}

export const DEFAULT_EBOOK_OPTIONS: EbookImportOptions = { access: "ONLINE", watermark: true };

export function readEbookOptions(json: unknown): EbookImportOptions {
  const o = (json && typeof json === "object" ? json : {}) as Partial<Record<keyof EbookImportOptions, unknown>>;
  return { access: o.access === "DOWNLOAD" ? "DOWNLOAD" : "ONLINE", watermark: o.watermark !== false };
}

// ── Finding a row's file ─────────────────────────────────────────────────────

/** A part of a path as compared: accents, case, and spaces against underscores aside. */
const foldPart = (part: string) =>
  part
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\s_]+/g, " ")
    .trim();

const stem = (part: string) => part.replace(/\.[a-z0-9]{1,5}$/, "");

/** "C:\Livres\Achebe.pdf", "./Achebe.pdf", "file:///...": the parts of the path. */
function pathParts(cell: string): string[] {
  let path = cell.trim().replace(/^["']|["']$/g, "");
  if (/%[0-9a-f]{2}/i.test(path)) {
    try {
      path = decodeURIComponent(path);
    } catch {
      // Not percent-encoded after all.
    }
  }
  path = path.replace(/\\/g, "/").replace(/^file:\/+/i, "").replace(/^[a-z]:\//i, "");
  return path.split("/").map(foldPart).filter((p) => p && p !== ".");
}

type Found = { entry: ZipEntry } | { problem: "NOT_FOUND" } | { problem: "AMBIGUOUS"; names: string[] };

/**
 * Finds the file a cell names, by its name, then by as many of its folders as
 * the cell gives (a whole path copied from the computer works too). A name
 * without its extension finds the PDF or EPUB of that name.
 */
export function archiveIndex(entries: ZipEntry[]) {
  type Item = { entry: ZipEntry; parts: string[] };
  const byName = new Map<string, Item[]>();
  const byStem = new Map<string, Item[]>();
  const add = (map: Map<string, Item[]>, key: string, item: Item) => map.set(key, [...(map.get(key) ?? []), item]);
  for (const entry of entries) {
    if (isHidden(entry.name)) continue;
    const parts = pathParts(entry.name);
    const last = parts.at(-1);
    if (!last) continue;
    add(byName, last, { entry, parts });
    if (isEbookName(entry.name)) add(byStem, stem(last), { entry, parts });
  }

  return (cell: string): Found => {
    const parts = pathParts(cell);
    const last = parts.at(-1);
    if (!last) return { problem: "NOT_FOUND" };
    let pool = byName.get(last) ?? [];
    if (!pool.length && !/\.[a-z0-9]{2,5}$/.test(last)) pool = byStem.get(last) ?? [];
    if (!pool.length) return { problem: "NOT_FOUND" };
    // How many folders, counted up from the file, the cell and the ZIP agree on.
    const agree = (item: Item) => {
      let k = 1;
      while (k < parts.length && k < item.parts.length && parts[parts.length - 1 - k] === item.parts[item.parts.length - 1 - k]) k++;
      return k;
    };
    const best = Math.max(...pool.map(agree));
    const top = pool.filter((item) => agree(item) === best);
    return top.length === 1 ? { entry: top[0]!.entry } : { problem: "AMBIGUOUS", names: top.map((t) => t.entry.name) };
  };
}

// ── A list made from the files ───────────────────────────────────────────────

const GENERATED_HEADINGS = {
  en: ["File", "ISBN", "Title", "Authors", "Year", "Categories", "Description"],
  fr: ["Fichier", "ISBN", "Titre", "Auteurs", "Année", "Catégories", "Description"],
};
const GENERATED_FIELDS: EbookField[] = ["FILE", "ISBN", "TITLE", "AUTHORS", "PUBLISHED", "CATEGORIES", "DESCRIPTION"];
/** EPUBs larger than this are not opened for their details. */
const DETAILS_MAX_BYTES = 60 * 1024 * 1024;
const DESCRIPTION_MAX = 2000;

/** An ISBN in a file's name ("Achebe - Things Fall Apart - 978-0-385-47454-2.pdf"), if one checks. */
function isbnInName(name: string): Isbn | null {
  for (const found of name.matchAll(/(?<![\dX])(?:97[89](?:[- ]?\d){10}|\d(?:[- ]?\d){8}[- ]?[\dX])(?![\dX])/gi)) {
    const isbn = readIsbn(found[0]);
    if (isbn?.checks && !isbn.padded) return isbn;
  }
  return null;
}

/** A title from a file's name: "Things_Fall_Apart (1958).pdf" is "Things Fall Apart (1958)". */
function titleFromName(name: string, isbn: Isbn | null): string {
  let title = baseName(name).replace(/\.(pdf|epub)$/i, "");
  if (isbn) title = title.replace(/(?:97[89](?:[- ]?\d){10}|\d(?:[- ]?\d){8}[- ]?[\dX])/i, " ");
  return title
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–_.,]+|[\s\-–_.,]+$/g, "");
}

export interface GeneratedList {
  headers: string[];
  rows: string[][];
  mapping: EbookField[];
}

/** Name order, without the extension first: "Tome.pdf" before "Tome 2.pdf", "Tome 2" before "Tome 10". */
function byName(a: string, b: string, lang: string): number {
  const options = { numeric: true, sensitivity: "base" } as const;
  const stem = (name: string) => name.replace(/\.[^./]+$/, "");
  return stem(a).localeCompare(stem(b), lang, options) || a.localeCompare(b, lang, options);
}

/**
 * One row per PDF or EPUB of the ZIP, in name order, with what can be read:
 * an EPUB's title, authors, year, ISBN and description, an ISBN in the name,
 * else a title from the name. EPUBs are opened until `budgetMs` has run out.
 */
export async function listFromFiles(zipPath: string, entries: ZipEntry[], lang: "en" | "fr", budgetMs = 45_000): Promise<GeneratedList> {
  const until = Date.now() + budgetMs;
  const files = entries
    .filter((e) => isEbookName(e.name))
    .sort((a, b) => byName(a.name, b.name, lang));
  const rows: string[][] = [];
  for (const entry of files) {
    let isbn = isbnInName(baseName(entry.name));
    let title = "";
    let authors = "";
    let year = "";
    let description = "";
    if (/\.epub$/i.test(entry.name) && entry.size <= DETAILS_MAX_BYTES && !unreadable(entry, DETAILS_MAX_BYTES) && Date.now() < until) {
      try {
        const details = epubDetails(await readZipEntry(zipPath, entry, DETAILS_MAX_BYTES));
        title = details.title;
        authors = details.authors.join("; ");
        year = String(yearOf(details.date) ?? "");
        description = details.description.slice(0, DESCRIPTION_MAX);
        const found = details.identifiers
          .map((id) => readIsbn(id.replace(/^(?:urn:)?isbn:?\s*/i, "")))
          .filter((i): i is Isbn => !!i?.checks)
          .sort((a, b) => b.isbn.length - a.isbn.length)[0];
        isbn = found ?? isbn;
      } catch {
        // Not an EPUB that can be read: the run will say so.
      }
    }
    rows.push([entry.name, isbn?.isbn ?? "", title || titleFromName(entry.name, isbn), authors, year, "", description]);
  }
  return { headers: GENERATED_HEADINGS[lang], rows, mapping: GENERATED_FIELDS };
}

// ── The plan ─────────────────────────────────────────────────────────────────

/** The book a file goes to: one the catalogue has, or a new one. Shared by its rows. */
export interface EbookBook {
  /** The ISBN-13 form, the same for every row of the book. */
  key: string;
  bookId: string | null;
  create: Omit<BookWrite, "quantity" | "delta"> | null;
  /** What changes in a book the catalogue has (from the first row that names it). */
  update: Omit<BookWrite, "quantity" | "delta"> | null;
}

export interface EbookWrite {
  book: EbookBook;
  /** The file to add, by its path in the ZIP; null when the book already has it. */
  file: { name: string; label: string | null } | null;
}

export interface PlannedEbookRow {
  index: number;
  outcome: Outcome;
  bookId: string | null;
  title: string;
  isbn: string | null;
  authors: string[];
  categories: string[];
  /** The file's path in the ZIP, once found. */
  file: string | null;
  label: string | null;
  messages: BookMessage[];
  /** FILE, and the book's fields that change. */
  changes: string[];
  write: EbookWrite | null;
}

export interface EbooksPlan {
  rows: PlannedEbookRow[];
  counts: Record<Outcome, number>;
  /** PDFs and EPUBs of the ZIP that no row names. */
  unlisted: string[];
}

export interface EbookPlanInput {
  rows: string[][];
  lines: number[];
  mapping: (EbookField | null)[];
  excluded: number[];
  options: EbookImportOptions;
  entries: ZipEntry[];
}

/** What the plan knows of a book while going through its rows. */
interface Group {
  /** The row that describes the book: the first with its ISBN. */
  first: number;
  title: string;
  book: EbookBook | null;
  changes: string[];
  /** The first row that will be imported: it carries the book's changes on screen. */
  carrier: number | null;
  /** Files this list adds to it. */
  adding: number;
}

const ZIP_PROBLEM_CODES = { LOCKED: "FILE_LOCKED", COMPRESSION: "FILE_COMPRESSION", TOO_LARGE: "FILE_TOO_LARGE" } as const;

export async function planEbooks(db: DbTx, job: EbookPlanInput): Promise<EbooksPlan> {
  const { mapping } = job;
  const excluded = new Set(job.excluded);
  const read = job.rows.map((cells) => {
    const raw = (field: EbookField) => {
      const column = mapping.indexOf(field);
      return column >= 0 ? (cells[column] ?? "") : "";
    };
    return {
      book: readBookCells((field) => (isEbookField(field) ? raw(field) : "")),
      fileCell: raw("FILE").trim(),
      label: raw("LABEL").replace(/\s+/g, " ").trim().slice(0, 120) || null,
    };
  });

  const find = archiveIndex(job.entries);
  const found = read.map((r) => (r.fileCell ? find(r.fileCell) : null));

  const [known, names] = await Promise.all([
    booksWithIsbns(db, read.map((r) => r.book.isbn).filter((i): i is Isbn => !!i)),
    catalogueNames(db, read.map((r) => r.book)),
  ]);
  const knownIds = [...known.values()].map((b) => b.id);
  const held = knownIds.length
    ? await db.ebookFile.findMany({
        where: { bookId: { in: knownIds } },
        select: { bookId: true, fileName: true, file: { select: { size: true } } },
      })
    : [];
  const filesOf = new Map<string, { name: string; size: number }[]>();
  for (const f of held) filesOf.set(f.bookId, [...(filesOf.get(f.bookId) ?? []), { name: foldPart(f.fileName), size: f.file.size }]);

  const counts: Record<Outcome, number> = { CREATE: 0, UPDATE: 0, UNCHANGED: 0, ERROR: 0, EXCLUDED: 0 };
  const rows: PlannedEbookRow[] = [];
  const groups = new Map<string, Group>();
  const claimed = new Map<string, number>();
  const listed = new Set<string>();
  const lineOf = (index: number) => String(job.lines[index] ?? index + 1);

  read.forEach((r, index) => {
    const messages = [...r.book.messages];
    const left = excluded.has(index);
    const error = (field: string | null, code: string, text: string, value?: string) => messages.push(msg(field, "ERROR", code, text, value));
    const errors = () => messages.some((m) => m.severity === "ERROR");

    // The file.
    const where = found[index];
    let entry: ZipEntry | null = null;
    if (!r.fileCell) {
      error("FILE", "FILE_MISSING", "No file named: give the name of the book's file in the ZIP.");
    } else if (!where || "problem" in where) {
      if (where?.problem === "AMBIGUOUS") {
        error("FILE", "FILE_AMBIGUOUS", "Several files of the ZIP have this name: give its folder too.", where.names.slice(0, 3).join(", "));
      } else {
        error("FILE", "FILE_NOT_FOUND", "There is no file of this name in the ZIP.", r.fileCell);
      }
    } else {
      listed.add(where.entry.name);
      const problem = unreadable(where.entry, MAX_EBOOK_BYTES);
      const earlier = claimed.get(where.entry.name);
      if (!isEbookName(where.entry.name)) {
        error("FILE", "FILE_NOT_EBOOK", "Not a PDF or EPUB file.", baseName(where.entry.name));
      } else if (problem) {
        error("FILE", ZIP_PROBLEM_CODES[problem.code as keyof typeof ZIP_PROBLEM_CODES] ?? "FILE_DAMAGED", problem.message);
      } else if (earlier !== undefined && !left) {
        error("FILE", "FILE_IN_OTHER_ROW", "Another row of the list names this file.", lineOf(earlier));
      } else {
        entry = where.entry;
        if (!left) claimed.set(entry.name, index);
      }
    }

    // The book.
    const key = r.book.isbn?.key ?? null;
    const match = key ? (known.get(key) ?? null) : null;
    let group = key && !left ? groups.get(key) : undefined;
    if (key && !left && !group) {
      // The first row with this ISBN describes the book.
      group = { first: index, title: r.book.title, book: null, changes: [], carrier: null, adding: 0 };
      groups.set(key, group);
      if (match?.deletedAt) {
        error("ISBN", "BOOK_IN_RECYCLE_BIN", "This book is in the recycle bin: restore it first.", match.title);
      } else if (!match) {
        const before = messages.length;
        newBookProblems(r.book, error);
        const isbn = r.book.isbn!;
        const year = r.book.year;
        if (messages.length === before && year) {
          group.book = {
            key,
            bookId: null,
            create: { data: newBookData({ ...r.book, isbn, year }), authors: names.authorsOf(r.book), categories: names.categoriesOf(r.book) },
            update: null,
          };
        }
      } else {
        const change = changesTo(match, r.book, names.authorsOf(r.book), names.categoriesOf(r.book), messages);
        group.changes = change.changes;
        group.book = {
          key,
          bookId: match.id,
          create: null,
          update: change.changes.length ? { data: change.data, authors: change.authors, categories: change.categories } : null,
        };
        if (match.format === "PHYSICAL") messages.push(msg(null, "INFO", "BECOMES_BOTH", "The printed book becomes print and e-book."));
      }
    } else if (group) {
      if (!group.book) {
        error(null, "BOOK_OF_ERROR", "The row that describes this book cannot be imported.", lineOf(group.first));
      } else if (r.book.title && group.title && fold(r.book.title) !== fold(group.title)) {
        error("TITLE", "ISBN_OTHER_TITLE", "Another row has this ISBN with another title.", lineOf(group.first));
      }
    }

    // What the file does to the book.
    let file: EbookWrite["file"] = null;
    if (entry && group?.book && !left && !errors()) {
      const has = match && !match.deletedAt ? (filesOf.get(match.id) ?? []) : [];
      const named = foldPart(baseName(entry.name));
      if (has.some((f) => f.size === entry.size && f.name === named)) {
        messages.push(msg("FILE", "INFO", "FILE_ALREADY_THERE", "The book already has this file."));
      } else if (has.length + group.adding >= MAX_FILES_PER_BOOK) {
        error("FILE", "TOO_MANY_FILES", `A book can have ${MAX_FILES_PER_BOOK} e-book files at most.`, String(MAX_FILES_PER_BOOK));
      } else {
        group.adding++;
        file = { name: entry.name, label: r.label };
      }
    }

    let outcome: Outcome;
    let changes: string[] = [];
    let write: EbookWrite | null = null;
    if (left) {
      outcome = "EXCLUDED";
    } else if (errors() || !group?.book) {
      outcome = "ERROR";
    } else {
      const book = group.book;
      const carries = group.carrier === null;
      if (carries) group.carrier = index;
      else if (!book.bookId) messages.push(msg(null, "INFO", "VOLUME_OF_LINE", "Another file of the book on another row.", lineOf(group.carrier!)));
      // A new book has nothing to change: only rows of books already there list changes.
      if (!book.bookId) outcome = "CREATE";
      else {
        changes = [...(file ? ["FILE"] : []), ...(carries ? group.changes : [])];
        outcome = changes.length ? "UPDATE" : "UNCHANGED";
      }
      if (outcome !== "UNCHANGED") write = { book, file };
      if (carries && (book.create ?? book.update)) noteNewNames((book.create ?? book.update)!, messages);
    }
    counts[outcome]++;
    rows.push({
      index,
      outcome,
      bookId: match?.id ?? null,
      title: r.book.title || group?.title || match?.title || (entry ? baseName(entry.name) : ""),
      isbn: r.book.isbn?.isbn ?? null,
      authors: r.book.authors,
      categories: r.book.categories,
      file: entry?.name ?? (where && "entry" in where ? where.entry.name : null),
      label: r.label,
      messages,
      changes,
      write,
    });
  });

  const unlisted = job.entries.filter((e) => isEbookName(e.name) && !listed.has(e.name)).map((e) => e.name);
  return { rows, counts, unlisted };
}
