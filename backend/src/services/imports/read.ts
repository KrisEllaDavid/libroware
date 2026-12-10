/**
 * Reading an uploaded list into rows of text: Excel (.xlsx, .xls),
 * OpenDocument (.ods), or a CSV or tab-separated export.
 *
 * Every cell comes out as the text a person sees in it: numbers as shown
 * (leading zeros kept), long numbers in full rather than as 2.37E+11, dates
 * as yyyy-mm-dd. A text file is read as UTF-8, or as Windows-1252 (what
 * Excel writes on a French Windows) when it is not valid UTF-8; SheetJS finds
 * the separator (comma, semicolon or tab).
 *
 * The file's type is decided by its first bytes, never by its name.
 */

import * as XLSX from "xlsx";
import * as cptable from "xlsx/dist/cpexcel.full.mjs";

XLSX.set_cptable(cptable);

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
/** Rows below the headings: a large university's intake, with room to spare. */
export const MAX_ROWS = 10_000;
export const MAX_COLUMNS = 60;
/** Title rows above the headings are looked for this far down. */
const HEADING_SEARCH = 20;

/** A file that is not a list this module can read, with what to tell the person. */
export class UnreadableList extends Error {}

export interface Sheet {
  name: string;
  /** Every non-empty row of the sheet, as text, trailing empty cells dropped. */
  rows: string[][];
  /** Each row's line number in the sheet (1 for the first line). */
  lines: number[];
}

const startsWith = (bytes: Uint8Array, magic: number[]) => magic.every((b, i) => bytes[i] === b);
const ZIP = [0x50, 0x4b, 0x03, 0x04];
const CFB = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const PDF = [0x25, 0x50, 0x44, 0x46];

const WHAT_WE_READ = "Upload an Excel (.xlsx, .xls), OpenDocument (.ods) or CSV file.";

/** Text in UTF-8 when it is valid UTF-8, else Windows-1252. */
function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** What a person reads in the cell. */
function cellText(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.v === undefined || cell.v === null) return "";
  let text: string;
  if (cell.t === "n" && typeof cell.v === "number") {
    const format = typeof cell.z === "string" ? cell.z : "";
    if (format && XLSX.SSF.is_date(format)) {
      text = XLSX.SSF.format("yyyy-mm-dd", cell.v);
    } else if (cell.w && !/e[+-]/i.test(cell.w)) {
      text = cell.w;
    } else {
      text = Number.isInteger(cell.v) ? String(cell.v) : String(cell.v);
    }
  } else if (cell.t === "d" && cell.v instanceof Date) {
    text = cell.v.toISOString().slice(0, 10);
  } else if (cell.t === "b") {
    text = cell.v ? "TRUE" : "FALSE";
  } else {
    text = cell.w ?? String(cell.v);
  }
  return text.replace(/\s+/g, " ").trim();
}

function sheetRows(ws: XLSX.WorkSheet): Omit<Sheet, "name"> {
  const ref = ws["!ref"];
  if (!ref) return { rows: [], lines: [] };
  const range = XLSX.utils.decode_range(ref);
  const lastRow = Math.min(range.e.r, range.s.r + MAX_ROWS + HEADING_SEARCH);
  const lastCol = Math.min(range.e.c, range.s.c + MAX_COLUMNS - 1);
  const rows: string[][] = [];
  const lines: number[] = [];
  for (let r = range.s.r; r <= lastRow; r++) {
    const row: string[] = [];
    for (let c = range.s.c; c <= lastCol; c++) {
      row.push(cellText(ws[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined));
    }
    while (row.length && row[row.length - 1] === "") row.pop();
    if (row.length) {
      rows.push(row);
      lines.push(r + 1);
    }
  }
  if (range.e.r - range.s.r > MAX_ROWS + HEADING_SEARCH) {
    throw new UnreadableList(`A list can have ${MAX_ROWS.toLocaleString("en")} rows at most. Split it into several files.`);
  }
  return { rows, lines };
}

/** Every sheet of the file, in order. Throws UnreadableList for anything else. */
export function readList(bytes: Uint8Array): Sheet[] {
  if (bytes.length === 0) throw new UnreadableList("The file is empty.");
  if (bytes.length > MAX_IMPORT_BYTES) throw new UnreadableList("The file is larger than 10 MB.");
  if (startsWith(bytes, PDF)) throw new UnreadableList(`PDF lists cannot be read yet. ${WHAT_WE_READ}`);

  let book: XLSX.WorkBook;
  try {
    if (startsWith(bytes, ZIP) || startsWith(bytes, CFB)) {
      book = XLSX.read(bytes, { type: "array", cellDates: false, cellNF: true, dense: false });
    } else {
      // Binary that is neither a workbook nor text: an image, an archive, a Word file...
      if (bytes.subarray(0, 4096).includes(0)) throw new UnreadableList(WHAT_WE_READ);
      // raw: values stay as typed, so "000123" and "+237 6..." are not turned into numbers.
      book = XLSX.read(decodeText(bytes), { type: "string", raw: true, dense: false });
    }
  } catch (err) {
    if (err instanceof UnreadableList) throw err;
    throw new UnreadableList(`The file could not be read. ${WHAT_WE_READ}`);
  }

  const sheets = book.SheetNames.map((name) => ({ name, ...sheetRows(book.Sheets[name]!) }));
  if (sheets.every((s) => s.rows.length === 0)) throw new UnreadableList("The file has no rows.");
  return sheets;
}

/** The sheet most likely to be the list: the one with the most rows. */
export function largestSheet(sheets: Sheet[]): number {
  let best = 0;
  sheets.forEach((s, i) => {
    if (s.rows.length > sheets[best]!.rows.length) best = i;
  });
  return best;
}

/**
 * Where the headings are: the row, among the first few, with the most cells
 * that read as known headings; failing that, the first row with two or more
 * cells. Lists often start with a title or the institution's name.
 */
export function guessHeaderRow(rows: string[][], isHeading: (cell: string) => boolean): number {
  let best = -1;
  let bestScore = 1;
  for (let i = 0; i < Math.min(rows.length, HEADING_SEARCH); i++) {
    const score = rows[i]!.filter((cell) => cell && isHeading(cell)).length;
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  }
  if (best >= 0) return best;
  const firstWide = rows.findIndex((row) => row.filter(Boolean).length >= 2);
  return firstWide >= 0 ? firstWide : 0;
}

/** Column letters as in a spreadsheet: A … Z, AA … */
export function columnLetter(index: number): string {
  let n = index + 1;
  let letters = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    letters = String.fromCharCode(65 + r) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * The headings and the rows below them, all the same width, with each row's
 * line in the sheet. A column with no heading is named by its letter.
 */
export function table(sheet: Sheet, headerRow: number): { headers: string[]; rows: string[][]; lines: number[] } {
  const { rows } = sheet;
  const below = rows.slice(headerRow + 1);
  const width = Math.min(MAX_COLUMNS, Math.max(rows[headerRow]?.length ?? 0, ...below.map((r) => r.length), 1));
  const headers = Array.from({ length: width }, (_, c) => rows[headerRow]?.[c] || columnLetter(c));
  if (below.length > MAX_ROWS) {
    throw new UnreadableList(`A list can have ${MAX_ROWS.toLocaleString("en")} rows at most. Split it into several files.`);
  }
  return {
    headers,
    rows: below.map((row) => Array.from({ length: width }, (_, c) => row[c] ?? "")),
    lines: sheet.lines.slice(headerRow + 1),
  };
}

/** Lower case, accents and punctuation gone: "N° Matricule" and "n matricule" are one heading. */
export function normaliseHeading(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
