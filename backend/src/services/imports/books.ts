/**
 * Importing the book catalogue from a list: which column holds what, and
 * what each row will do.
 *
 * Books are matched on ISBN, an ISBN-10 and its ISBN-13 being the same book,
 * however the catalogue or the list writes them (hyphens, spaces, "ISBN"),
 * so importing the same list twice updates books rather than duplicating
 * them. A matched book is updated with what the row says; an empty cell never
 * clears anything, and authors and categories are added, never taken away.
 * Authors and categories are matched by name, accents and case aside, and the
 * ones the catalogue does not have yet are added with the books.
 *
 * A list can give one row per title, with its number of copies, or one row
 * per copy, as an inventory register does: then the rows with the same ISBN
 * are counted as that book's copies.
 *
 * Everything here only reads: `planBooks` is the dry run the admin sees, and
 * the run (run.ts) follows the same plan.
 */

import { Prisma, type Author, type Book, type Category } from "@prisma/client";
import type { DbTx } from "../../db.js";
import { type Headings, looksLikeHeadingOf, suggestFields } from "./headings.js";
import type { Outcome, Severity } from "./members.js";
import { normaliseHeading } from "./read.js";

// ── Fields ───────────────────────────────────────────────────────────────────

export const BOOK_FIELDS = [
  "ISBN",
  "TITLE",
  "SUBTITLE",
  "AUTHORS",
  "CATEGORIES",
  "PUBLISHED",
  "PAGES",
  "COPIES",
  "DESCRIPTION",
] as const;
export type BookField = (typeof BOOK_FIELDS)[number];
export const isBookField = (v: unknown): v is BookField => BOOK_FIELDS.includes(v as BookField);

/** Headings each field goes by in lists, in English and French, as normaliseHeading gives them. */
export const BOOK_HEADING_NAMES: Record<BookField, string[]> = {
  ISBN: [
    "isbn", "isbn 13", "isbn13", "isbn 10", "isbn10", "n isbn", "no isbn", "numero isbn", "code isbn", "ean",
    "ean 13", "ean13", "code barre", "code barres", "code a barres", "barcode",
  ],
  TITLE: [
    "titre", "titres", "title", "titles", "titre de l ouvrage", "titre du livre", "titre de l oeuvre", "intitule",
    "ouvrage", "ouvrages", "livre", "livres", "book title", "titre principal", "designation", "book", "books",
  ],
  SUBTITLE: ["sous titre", "sous titres", "subtitle", "sub title", "complement du titre", "complement de titre"],
  AUTHORS: [
    "auteur", "auteurs", "auteur s", "author", "authors", "author s", "nom de l auteur", "nom des auteurs",
    "nom auteur", "auteur principal", "ecrivain", "writer", "written by", "by",
  ],
  CATEGORIES: [
    "categorie", "categories", "category", "categorie s", "genre", "genres", "rayon", "domaine", "domaines",
    "discipline", "matiere", "sujet", "sujets", "subject", "subjects", "theme", "themes", "classification",
    "section", "rubrique",
  ],
  PUBLISHED: [
    "annee", "annee de publication", "annee d edition", "annee edition", "annee de parution", "date de publication",
    "date d edition", "date de parution", "date d edition", "parution", "publication", "published",
    "publication year", "publication date", "year", "year published", "date", "copyright", "edition",
  ],
  PAGES: [
    "pages", "nombre de pages", "nb pages", "nb de pages", "nbre de pages", "nbre pages", "pagination",
    "page count", "number of pages", "pages count", "pp",
  ],
  COPIES: [
    "exemplaires", "exemplaire", "nombre d exemplaires", "nb exemplaires", "nb d exemplaires", "nbre d exemplaires",
    "nbre exemplaires", "nombre exemplaires", "nb ex", "ex", "copies", "number of copies", "quantity", "quantite",
    "qte", "qty", "stock", "nombre", "total",
  ],
  DESCRIPTION: ["description", "resume", "summary", "abstract", "presentation", "quatrieme de couverture"],
};

const BOOK_HEADINGS: Headings<BookField> = { fields: BOOK_FIELDS, names: BOOK_HEADING_NAMES };

/** Whether a cell reads as a column heading of a book list. */
export const looksLikeBookHeading = looksLikeHeadingOf(BOOK_HEADINGS);

/** A field for each column of a book list (see suggestFields). */
export const suggestBookMapping = (headers: string[], memory: Map<string, string>): (BookField | null)[] =>
  suggestFields(BOOK_HEADINGS, headers, memory);

// ── Options ──────────────────────────────────────────────────────────────────

/** One row per title (with its number of copies), or one row per copy (an inventory register). */
export type RowsAre = "TITLES" | "COPIES";
/** The copies a list gives: how many the library holds, or how many it has just received. */
export type CopiesMode = "TOTAL" | "ADD";

export interface BookImportOptions {
  rowsAre: RowsAre;
  copies: CopiesMode;
}

export const DEFAULT_BOOK_OPTIONS: BookImportOptions = { rowsAre: "TITLES", copies: "TOTAL" };

export function readBookOptions(json: unknown): BookImportOptions {
  const o = (json && typeof json === "object" ? json : {}) as Partial<Record<keyof BookImportOptions, unknown>>;
  return {
    rowsAre: o.rowsAre === "COPIES" ? "COPIES" : "TITLES",
    copies: o.copies === "ADD" ? "ADD" : "TOTAL",
  };
}

// ── ISBN ─────────────────────────────────────────────────────────────────────

export interface Isbn {
  /** As it is stored: digits only (and a final X), as the list gives it. */
  isbn: string;
  /** The ISBN-13 form: an ISBN-10 and its ISBN-13 are one book. */
  key: string;
  /** Whether the last digit checks. */
  checks: boolean;
  /** A leading zero the spreadsheet had dropped (the ISBN was typed as a number). */
  padded: boolean;
}

const isbn10Checks = (isbn: string) =>
  [...isbn].reduce((sum, c, i) => sum + (10 - i) * (c === "X" ? 10 : Number(c)), 0) % 11 === 0;
const isbn13Digit = (twelve: string) =>
  String((10 - ([...twelve].reduce((sum, c, i) => sum + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10);

/** An ISBN as lists and catalogues write it ("ISBN 978-2-07-036822-8", 2070368227), or null. */
export function readIsbn(text: string): Isbn | null {
  let t = text.toUpperCase().trim();
  t = t.replace(/^ISBN(?:[- ]?1[03])?\s*:?\s*/, "");
  t = t.replace(/[\s.\-‐-―_]/g, "");
  let padded = false;
  if (/^\d{8}[\dX]$/.test(t)) {
    t = `0${t}`;
    padded = true;
  }
  if (/^\d{9}[\dX]$/.test(t)) {
    const twelve = `978${t.slice(0, 9)}`;
    return { isbn: t, key: twelve + isbn13Digit(twelve), checks: isbn10Checks(t), padded };
  }
  if (/^\d{13}$/.test(t)) {
    return { isbn: t, key: t, checks: isbn13Digit(t.slice(0, 12)) === t[12], padded: false };
  }
  return null;
}

/** The ways a catalogue may already store this ISBN (normalised), to find it. */
function storedForms(isbn: Isbn): string[] {
  const forms = new Set([isbn.isbn, isbn.key]);
  if (isbn.key.startsWith("978")) {
    const nine = isbn.key.slice(3, 12);
    const sum = [...nine].reduce((s, c, i) => s + (10 - i) * Number(c), 0);
    const digit = (11 - (sum % 11)) % 11;
    forms.add(nine + (digit === 10 ? "X" : String(digit)));
  }
  return [...forms];
}

// ── Reading a row ────────────────────────────────────────────────────────────

export interface BookMessage {
  /** A BookField, or for e-books FILE or LABEL. */
  field: string | null;
  severity: Severity;
  /** For the screen to say in the admin's language; `text` is the English. */
  code: string;
  text: string;
  value?: string;
}

export const msg = (field: string | null, severity: Severity, code: string, text: string, value?: string): BookMessage => ({
  field,
  severity,
  code,
  text,
  ...(value !== undefined && { value }),
});

export const fold = (text: string) => normaliseHeading(text);

/** A word in capitals: a surname as French lists write it ("NKOULOU"). */
const inCapitals = (w: string) => /\p{L}/u.test(w) && w === w.toUpperCase() && w.replace(/[^\p{L}]/gu, "").length > 1;
const gentle = (w: string) => w.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toUpperCase());

/** Names that say there is no one author to name. */
const NO_AUTHOR = new Set(["collectif", "anonyme", "anonymous", "anon", "divers", "various", "inconnu", "unknown", "n a", "na", "sans auteur", "al"]);

/**
 * The authors a cell names: "Achebe, Chinua; Soyinka, Wole",
 * "Mariama Bâ et Aminata Sow Fall", "BÂ Mariama". Surnames in capitals go
 * last and lose their capitals; "Surname, First names" is turned round.
 */
export function readAuthors(cell: string): string[] {
  const names: string[] = [];
  for (const part of cell.split(/\s*(?:;|\/|&|\||\n|\s(?:and|et)\s)\s*/i)) {
    const pieces = part
      .replace(/\bet\s+al\.?$/i, "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (pieces.length === 2) {
      const [a, b] = pieces as [string, string];
      const words = (s: string) => s.split(" ").filter(Boolean).length;
      // Two names of two words or more: two authors. Otherwise "Surname, First names".
      if (words(a) >= 2 && words(b) >= 2) names.push(a, b);
      else names.push(`${b} ${a}`);
    } else {
      names.push(...pieces);
    }
  }
  return names
    .map((name) => {
      const words = name.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
      const caps = words.filter(inCapitals);
      if (caps.length === words.length) return words.map(gentle).join(" ");
      if (caps.length) return [...words.filter((w) => !inCapitals(w)), ...caps.map(gentle)].join(" ");
      return words.join(" ");
    })
    .filter((name) => name && !NO_AUTHOR.has(fold(name)));
}

/** The same person however the name is ordered or accented: "Bâ Mariama" is "Mariama Ba". */
export const authorKey = (name: string) => fold(name).split(" ").filter(Boolean).sort().join(" ");

/** The categories a cell names: "Roman; Littérature africaine". All capitals are calmed. */
export function readCategories(cell: string): string[] {
  return cell
    .split(/\s*[;,/|\n]\s*/)
    .map((c) => c.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((c) => (c === c.toUpperCase() && /\p{L}/u.test(c) ? c[0]! + c.slice(1).toLowerCase() : c));
}

export const categoryKey = (name: string) => fold(name);

export function yearOf(text: string): number | null {
  const found = text.match(/(?:^|\D)(1\d{3}|20\d{2})(?:\D|$)/);
  if (!found) return null;
  const year = Number(found[1]);
  return year <= new Date().getFullYear() + 1 ? year : null;
}

/** "223", "223 p.", "xii, 223 pages". */
function pagesOf(text: string): number | null {
  const found = text.trim().match(/^(?:[ivxlcdm]+\s*[,.;-]?\s*)?(\d{1,5})\s*(?:p|pp|pages?|pgs?)?\.?$/i);
  const pages = found ? Number(found[1]) : NaN;
  return pages >= 1 && pages <= 50_000 ? pages : null;
}

/** "3", "3 ex.", "3 exemplaires". */
function copiesOf(text: string): number | null {
  const found = text.trim().match(/^(\d{1,5})\s*(?:ex|exs|exemplaires?|copies?|cop|vol|volumes?)?\.?$/i);
  return found ? Number(found[1]) : null;
}

export interface ReadRow {
  isbn: Isbn | null;
  title: string;
  authors: string[];
  categories: string[];
  year: number | null;
  pages: number | null;
  /** null when the cell is empty or the column left out. */
  copies: number | null;
  description: string | null;
  /** Problems with the published year, said once the row is matched (an error only for a new book). */
  badYear: string | null;
  messages: BookMessage[];
}

/** `perCopy`: each row is one copy, and a column of copies means nothing. */
function readRow(cells: string[], mapping: (BookField | null)[], perCopy: boolean): ReadRow {
  return readBookCells((field) => {
    if (perCopy && field === "COPIES") return "";
    const column = mapping.indexOf(field);
    return column >= 0 ? (cells[column] ?? "") : "";
  });
}

/** A book as a row describes it: `raw` gives a field's cell, or "" when no column holds it. */
export function readBookCells(raw: (field: BookField) => string): ReadRow {
  const get = (field: BookField) => raw(field).replace(/\s+/g, " ").trim();
  const messages: BookMessage[] = [];

  const rawIsbn = get("ISBN");
  const isbn = rawIsbn ? readIsbn(rawIsbn) : null;
  if (!rawIsbn) {
    messages.push(msg("ISBN", "ERROR", "ISBN_MISSING", "There is no ISBN: books are matched on it."));
  } else if (!isbn) {
    messages.push(msg("ISBN", "ERROR", "ISBN_INVALID", "Not an ISBN: 10 or 13 digits (the last of 10 may be X).", rawIsbn));
  } else {
    if (isbn.padded) messages.push(msg("ISBN", "INFO", "ISBN_PADDED", "The spreadsheet had dropped the leading zero.", isbn.isbn));
    if (!isbn.checks) {
      messages.push(msg("ISBN", "WARNING", "ISBN_CHECK", "The last digit does not check: look for a typing mistake.", rawIsbn));
    }
  }

  const title = get("TITLE");
  const subtitle = get("SUBTITLE");

  const rawYear = get("PUBLISHED");
  const year = rawYear ? yearOf(rawYear) : null;

  const rawPages = get("PAGES");
  const pages = rawPages ? pagesOf(rawPages) : null;
  if (rawPages && !pages) messages.push(msg("PAGES", "WARNING", "PAGES_IGNORED", "Not a number of pages: left out.", rawPages));

  const rawCopies = get("COPIES");
  const copies = rawCopies ? copiesOf(rawCopies) : null;
  if (rawCopies && copies === null) {
    messages.push(msg("COPIES", "ERROR", "COPIES_INVALID", "Not a number of copies.", rawCopies));
  }

  const authors: string[] = [];
  for (const name of readAuthors(raw("AUTHORS"))) {
    if (name.length > 200) messages.push(msg("AUTHORS", "WARNING", "AUTHOR_IGNORED", "Too long for a name: left out.", `${name.slice(0, 40)}…`));
    else if (!authors.some((a) => authorKey(a) === authorKey(name))) authors.push(name);
  }
  const categories: string[] = [];
  for (const name of readCategories(raw("CATEGORIES"))) {
    if (name.length > 100) messages.push(msg("CATEGORIES", "WARNING", "CATEGORY_IGNORED", "Too long for a category: left out.", `${name.slice(0, 40)}…`));
    else if (!categories.some((c) => categoryKey(c) === categoryKey(name))) categories.push(name);
  }

  return {
    isbn,
    title: title && subtitle ? `${title}: ${subtitle}` : title || subtitle,
    authors,
    categories,
    year,
    pages,
    copies,
    description: get("DESCRIPTION") || null,
    badYear: rawYear && !year ? rawYear : null,
    messages,
  };
}

// ── The plan ─────────────────────────────────────────────────────────────────

/** An author or category: one the catalogue has (id), or one to add. */
export interface Named {
  id: string | null;
  key: string;
  name: string;
}

export interface BookWrite {
  /** The book's own fields that change (all of them for a new book). */
  data: {
    title?: string;
    isbn?: string;
    description?: string;
    publishedAt?: Date;
    pageCount?: number;
    format?: "BOTH";
  };
  /** A new book's copies. */
  quantity?: number;
  /** Copies added to a book (fewer when negative). */
  delta?: number;
  /** Authors and categories to give the book (added to the ones it has). */
  authors: Named[];
  categories: Named[];
}

export interface PlannedBookRow {
  index: number;
  outcome: Outcome;
  /** The book this row matched, if any (whatever the outcome). */
  bookId: string | null;
  title: string;
  isbn: string | null;
  authors: string[];
  categories: string[];
  /** The copies the book will have. */
  copies: number | null;
  messages: BookMessage[];
  /** For an update: the fields that change. */
  changes: BookField[];
  write: BookWrite | null;
}

export interface BooksPlan {
  rows: PlannedBookRow[];
  counts: Record<Outcome, number>;
}

export interface BookPlanInput {
  rows: string[][];
  /** Each row's line in the sheet, to point at another row. */
  lines: number[];
  mapping: (BookField | null)[];
  excluded: number[];
  options: BookImportOptions;
}

export type Known = Pick<Book, "id" | "title" | "isbn" | "description" | "publishedAt" | "pageCount" | "format" | "quantity" | "available" | "deletedAt"> & {
  authors: Pick<Author, "id" | "name">[];
  categories: Pick<Category, "id" | "name">[];
};

/** The books of the catalogue with one of these ISBNs, however it stores them. */
export async function booksWithIsbns(db: DbTx, isbns: Isbn[]): Promise<Map<string, Known>> {
  const forms = [...new Set(isbns.flatMap(storedForms))];
  if (!forms.length) return new Map();
  const found = await db.$queryRaw<{ id: string }[]>(
    Prisma.sql`SELECT id FROM "Book" WHERE upper(regexp_replace(isbn, '[^0-9Xx]', '', 'g')) = ANY(${forms})`,
  );
  if (!found.length) return new Map();
  const books: Known[] = await db.book.findMany({
    where: { id: { in: found.map((b) => b.id) } },
    select: {
      id: true, title: true, isbn: true, description: true, publishedAt: true, pageCount: true, format: true,
      quantity: true, available: true, deletedAt: true,
      authors: { select: { id: true, name: true } },
      categories: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  const byKey = new Map<string, Known>();
  for (const book of books) {
    const key = readIsbn(book.isbn)?.key;
    if (!key) continue;
    const held = byKey.get(key);
    // The same book twice (an ISBN-10 and its ISBN-13): the one not in the recycle bin.
    if (!held || (held.deletedAt && !book.deletedAt)) byKey.set(key, book);
  }
  return byKey;
}

/** The oldest of each name, accents, case and order aside. */
function byName<T extends { id: string; name: string }>(items: T[], key: (name: string) => string): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) if (!map.has(key(item.name))) map.set(key(item.name), item);
  return map;
}

/**
 * The catalogue's authors and categories, loaded only if the rows name some:
 * a row's names as the catalogue has them, or as new ones to add.
 */
export async function catalogueNames(db: DbTx, read: ReadRow[]) {
  const [authors, categories] = await Promise.all([
    read.some((r) => r.authors.length) ? db.author.findMany({ select: { id: true, name: true }, orderBy: { createdAt: "asc" } }) : [],
    read.some((r) => r.categories.length) ? db.category.findMany({ select: { id: true, name: true }, orderBy: { createdAt: "asc" } }) : [],
  ]);
  const authorByKey = byName(authors, authorKey);
  const categoryByKey = byName(categories, categoryKey);
  const named = (names: string[], map: Map<string, { id: string; name: string }>, key: (n: string) => string): Named[] =>
    names.map((name) => ({ id: map.get(key(name))?.id ?? null, key: key(name), name: map.get(key(name))?.name ?? name }));
  return {
    authorsOf: (r: ReadRow) => named(r.authors, authorByKey, authorKey),
    categoriesOf: (r: ReadRow) => named(r.categories, categoryByKey, categoryKey),
  };
}

/** Why a row cannot add a new book (no title, no year): each pushed as an error. */
export function newBookProblems(r: ReadRow, error: (field: BookField, code: string, text: string, value?: string) => void): void {
  if (!r.title) error("TITLE", "TITLE_MISSING", "The title is missing: a new book needs one.");
  if (r.badYear) error("PUBLISHED", "PUBLISHED_INVALID", "Not a year of publication.", r.badYear);
  else if (!r.year) error("PUBLISHED", "PUBLISHED_MISSING", "The year of publication is missing: a new book needs one.");
}

/** A new book's own fields, once newBookProblems has found none. */
export function newBookData(r: ReadRow & { isbn: Isbn; year: number }): BookWrite["data"] {
  return {
    title: r.title,
    isbn: r.isbn.isbn,
    publishedAt: new Date(Date.UTC(r.year, 0, 1)),
    ...(r.pages ? { pageCount: r.pages } : {}),
    ...(r.description ? { description: r.description } : {}),
  };
}

/**
 * What a row changes in a book the catalogue has, copies aside: an empty cell
 * changes nothing, and authors and categories are only added.
 */
export function changesTo(match: Known, r: ReadRow, authors: Named[], categories: Named[], messages: BookMessage[]) {
  const data: BookWrite["data"] = {};
  const changes: BookField[] = [];
  if (r.title && fold(r.title) !== fold(match.title)) {
    data.title = r.title;
    changes.push("TITLE");
    messages.push(msg("TITLE", "WARNING", "TITLE_CHANGES", "The catalogue has this ISBN under another title, which will change.", match.title));
  }
  if (r.badYear) messages.push(msg("PUBLISHED", "WARNING", "PUBLISHED_IGNORED", "Not a year of publication: left out.", r.badYear));
  if (r.year && r.year !== match.publishedAt.getUTCFullYear()) {
    data.publishedAt = new Date(Date.UTC(r.year, 0, 1));
    changes.push("PUBLISHED");
  }
  if (r.pages && r.pages !== match.pageCount) {
    data.pageCount = r.pages;
    changes.push("PAGES");
  }
  if (r.description && r.description !== match.description) {
    data.description = r.description;
    changes.push("DESCRIPTION");
  }
  const hasAuthor = new Set(match.authors.map((a) => authorKey(a.name)));
  const newAuthors = authors.filter((a) => !hasAuthor.has(a.key));
  if (newAuthors.length) changes.push("AUTHORS");
  const hasCategory = new Set(match.categories.map((c) => categoryKey(c.name)));
  const newCategories = categories.filter((c) => !hasCategory.has(c.key));
  if (newCategories.length) changes.push("CATEGORIES");
  return { data, changes, authors: newAuthors, categories: newCategories };
}

/** Says which of a write's authors and categories are new to the catalogue. */
export function noteNewNames(write: Pick<BookWrite, "authors" | "categories">, messages: BookMessage[]): void {
  const newAuthors = write.authors.filter((a) => !a.id).map((a) => a.name);
  const newCategories = write.categories.filter((c) => !c.id).map((c) => c.name);
  if (newAuthors.length) messages.push(msg("AUTHORS", "INFO", "NEW_AUTHORS", "New in the catalogue.", newAuthors.join(", ")));
  if (newCategories.length) messages.push(msg("CATEGORIES", "INFO", "NEW_CATEGORIES", "New in the catalogue.", newCategories.join(", ")));
}

export async function planBooks(db: DbTx, job: BookPlanInput): Promise<BooksPlan> {
  const { mapping, options } = job;
  const excluded = new Set(job.excluded);
  const perCopy = options.rowsAre === "COPIES";
  const read = job.rows.map((cells) => readRow(cells, mapping, perCopy));

  const [known, names] = await Promise.all([
    booksWithIsbns(db, read.map((r) => r.isbn).filter((i): i is Isbn => !!i)),
    catalogueNames(db, read),
  ]);

  // The first row of the list with each ISBN (rows left out aside), and in
  // an inventory register, how many rows it has: rows with another title are
  // not copies of it.
  const firstWith = new Map<string, number>();
  const copiesOfRow = new Map<number, number>();
  const otherTitle = (r: ReadRow, first: number) => !!r.title && !!read[first]!.title && fold(r.title) !== fold(read[first]!.title);
  read.forEach((r, index) => {
    if (!r.isbn || excluded.has(index)) return;
    const first = firstWith.get(r.isbn.key);
    if (first === undefined) firstWith.set(r.isbn.key, index);
    else if (otherTitle(r, first)) return;
    copiesOfRow.set(first ?? index, (copiesOfRow.get(first ?? index) ?? 0) + 1);
  });

  const counts: Record<Outcome, number> = { CREATE: 0, UPDATE: 0, UNCHANGED: 0, ERROR: 0, EXCLUDED: 0 };
  const rows: PlannedBookRow[] = [];
  const lineOf = (index: number) => String(job.lines[index] ?? index + 1);

  read.forEach((r, index) => {
    const messages = [...r.messages];
    const error = (field: BookField | null, code: string, text: string, value?: string) =>
      messages.push(msg(field, "ERROR", code, text, value));
    const match = r.isbn ? (known.get(r.isbn.key) ?? null) : null;
    const base = {
      index,
      bookId: match?.id ?? null,
      title: r.title || match?.title || "",
      isbn: r.isbn?.isbn ?? null,
      authors: r.authors,
      categories: r.categories,
    };
    const done = (outcome: Outcome, rest: Pick<PlannedBookRow, "copies" | "changes" | "write">) => {
      const final = excluded.has(index) ? "EXCLUDED" : outcome;
      counts[final]++;
      rows.push({ ...base, outcome: final, messages, ...rest, write: final === "EXCLUDED" ? null : rest.write });
    };

    // Another row with this ISBN came first.
    const first = r.isbn && !excluded.has(index) ? firstWith.get(r.isbn.key) : undefined;
    if (first !== undefined && first !== index) {
      const carrier = rows[first]!;
      if (!perCopy) {
        error("ISBN", "DUPLICATE_IN_LIST", "Also on another row of this list.", lineOf(first));
      } else if (otherTitle(r, first)) {
        error("TITLE", "ISBN_OTHER_TITLE", "Another row has this ISBN with another title.", lineOf(first));
      } else if (carrier.outcome === "ERROR") {
        // Only its ISBN matters: the rest of a copy's row is the book's.
        messages.splice(0, messages.length, ...messages.filter((m) => m.field === "ISBN" && m.severity !== "ERROR"));
        error(null, "COPY_OF_ERROR", "Another copy of a row that cannot be imported.", lineOf(first));
      } else {
        messages.splice(0, messages.length, ...messages.filter((m) => m.field === "ISBN"));
        messages.push(msg(null, "INFO", "COPY_OF_LINE", "Another copy of the book on another row.", lineOf(first)));
        return done("UNCHANGED", { copies: carrier.copies, changes: [], write: null });
      }
      return done("ERROR", { copies: null, changes: [], write: null });
    }

    if (match?.deletedAt) error("ISBN", "BOOK_IN_RECYCLE_BIN", "This book is in the recycle bin: restore it first.", match.title);

    // Copies this row gives, if any.
    const counted = perCopy ? (copiesOfRow.get(index) ?? 1) : r.copies;
    if (perCopy && counted && counted > 1) {
      messages.push(msg("COPIES", "INFO", "COPIES_COUNTED", "Rows of the list with this ISBN, counted as copies.", String(counted)));
    }

    const bookAuthors = names.authorsOf(r);
    const bookCategories = names.categoriesOf(r);
    let write: BookWrite | null = null;
    let copies: number | null = null;
    const changes: BookField[] = [];

    if (!match) {
      newBookProblems(r, error);
      copies = counted ?? 1;
      if (counted === null && mapping.includes("COPIES")) {
        messages.push(msg("COPIES", "INFO", "COPIES_DEFAULT", "No number of copies: one copy."));
      }
      if (copies === 0) error("COPIES", "COPIES_ZERO", "A printed book needs at least one copy.");
      if (r.isbn && r.year && r.title && copies > 0) {
        write = {
          data: newBookData({ ...r, isbn: r.isbn, year: r.year }),
          quantity: copies,
          authors: bookAuthors,
          categories: bookCategories,
        };
      }
    } else if (!match.deletedAt) {
      const found = changesTo(match, r, bookAuthors, bookCategories, messages);
      const { data } = found;
      changes.push(...found.changes);

      // Copies: those out on loan stay out, and the library cannot hold fewer.
      let delta = 0;
      copies = match.format === "DIGITAL" ? null : match.quantity;
      if (counted !== null) {
        const wanted = options.copies === "ADD" ? (match.format === "DIGITAL" ? 0 : match.quantity) + counted : counted;
        const out = match.quantity - match.available;
        if (match.format === "DIGITAL") {
          // An e-book only that the library now has in print.
          if (wanted > 0) {
            data.format = "BOTH";
            delta = wanted;
          }
        } else if (wanted === 0) {
          error("COPIES", "COPIES_ZERO", "A printed book needs at least one copy.");
        } else if (wanted < out) {
          error("COPIES", "COPIES_ON_LOAN", "More copies are on loan or requested: the library cannot hold fewer.", String(out));
        } else {
          delta = wanted - match.quantity;
        }
        if (delta) {
          changes.push("COPIES");
          copies = wanted;
        }
      }
      write = { data, ...(delta ? { delta } : {}), authors: found.authors, categories: found.categories };
    }

    let outcome: Outcome;
    if (messages.some((m) => m.severity === "ERROR") || !write) {
      outcome = "ERROR";
      write = null;
    } else if (!match) {
      outcome = "CREATE";
    } else {
      outcome = changes.length ? "UPDATE" : "UNCHANGED";
      if (outcome === "UNCHANGED") write = null;
    }
    if (write) noteNewNames(write, messages);
    done(outcome, { copies, changes, write });
  });

  return { rows, counts };
}
