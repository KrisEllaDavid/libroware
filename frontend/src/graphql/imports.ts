import { gql } from "@apollo/client";
import type { MemberCategory } from "../types";

/*
 * The import centre (admins only). Files go up and come down over plain HTTP
 * (utils/importFiles.ts); everything else is here.
 */

export type ImportKind = "MEMBERS" | "BOOKS" | "EBOOKS";
export type ImportStatus = "DRAFT" | "RUNNING" | "DONE" | "FAILED";
export type ImportOutcome = "CREATE" | "UPDATE" | "UNCHANGED" | "ERROR" | "EXCLUDED";
export type ImportResult = "CREATED" | "UPDATED" | "UNCHANGED" | "EXCLUDED" | "FAILED";
export type PasswordMode = "RANDOM" | "PATTERN";
export type MessageSeverity = "ERROR" | "WARNING" | "INFO";

/** The fields a column of a members list can fill, as the API names them. */
export const MEMBER_FIELDS = [
  "FULL_NAME",
  "LAST_NAME",
  "FIRST_NAME",
  "MATRICULE",
  "EMAIL",
  "PHONE",
  "GENDER",
  "NATIONALITY",
  "CATEGORY",
  "UNIT",
  "LEVEL",
  "POSITION",
  "ORGANISATION",
  "ID_NUMBER",
  "BIRTH_DATE",
] as const;
export type MemberField = (typeof MEMBER_FIELDS)[number];

/** The fields a column of a book list can fill. */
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

/** The fields a column of an e-books list (beside a ZIP) can fill. */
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
export type ImportField = MemberField | BookField | EbookField;

/** The fields of each kind of list, in the order they are offered. */
export const FIELDS_OF: Record<ImportKind, readonly ImportField[]> = {
  MEMBERS: MEMBER_FIELDS,
  BOOKS: BOOK_FIELDS,
  EBOOKS: EBOOK_FIELDS,
};

/** The parts a password rule can use. */
export const PASSWORD_PARTS = ["MATRICULE", "LASTNAME", "FIRSTNAME", "INITIALS", "BIRTHYEAR", "YEAR", "RANDOM4"] as const;

export interface ImportColumn {
  index: number;
  letter: string;
  heading: string;
  field: ImportField | null;
  samples: string[];
}

export interface MemberImportOptions {
  category: MemberCategory;
  passwordMode: PasswordMode;
  passwordPattern: string;
  rollover: boolean;
}

/** One row per title (with its copies), or one row per copy (an inventory register). */
export type BookRowsAre = "TITLES" | "COPIES";
/** The copies a list gives: the library's total, or copies just received. */
export type BookCopiesMode = "TOTAL" | "ADD";

export interface BookImportOptions {
  rowsAre: BookRowsAre;
  copies: BookCopiesMode;
}

/** For books that get their first e-book file from the import. */
export interface EbookImportOptions {
  access: "ONLINE" | "DOWNLOAD";
  watermark: boolean;
}

/** An e-books import's ZIP: kept on the server until the import has run. */
export interface ImportArchive {
  name: string;
  /** Null once the ZIP is no longer on the server. */
  size: number | null;
  files: number | null;
  /** The list's name; null when it was made from the files. */
  list: string | null;
}

export interface ImportSummary {
  id: string;
  kind: ImportKind;
  status: ImportStatus;
  fileName: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  total: number;
  processed: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  deactivated: number;
  hasCredentials: boolean;
  createdBy: { id: string; firstName: string; lastName: string } | null;
}

export interface ImportJob extends ImportSummary {
  sheetNames: string[];
  sheet: number;
  headerRow: number;
  topRows: string[][];
  /** Each of topRows' line in the sheet. */
  topLines: number[];
  rowCount: number;
  excludedCount: number;
  error: string | null;
  columns: ImportColumn[];
  /** Members imports only. */
  options: MemberImportOptions | null;
  /** Books imports only. */
  bookOptions: BookImportOptions | null;
  /** E-books imports only. */
  ebookOptions: EbookImportOptions | null;
  archive: ImportArchive | null;
}

export interface ImportMessage {
  field: string | null;
  severity: MessageSeverity;
  code: string;
  text: string;
  value: string | null;
}

export interface ImportRow {
  index: number;
  line: number;
  outcome: ImportOutcome;
  cells: string[];
  /** Members (null for books). */
  firstName: string | null;
  lastName: string | null;
  matricule: string | null;
  email: string | null;
  category: MemberCategory | null;
  memberId: string | null;
  /** Books (null for members). */
  book: ImportBookRow | null;
  changes: ImportField[];
  messages: ImportMessage[];
}

export interface ImportBookRow {
  title: string;
  isbn: string | null;
  authors: string[];
  categories: string[];
  /** The copies the book will have. */
  copies: number | null;
  bookId: string | null;
  /** E-books: the file's path in the ZIP, once found. */
  file: string | null;
  label: string | null;
}

export interface ImportPreview {
  create: number;
  update: number;
  unchanged: number;
  error: number;
  excluded: number;
  passwordStrength: "SAME_FOR_ALL" | "GUESSABLE" | "WEAK" | null;
  passwordExample: string | null;
  rolloverCount: number;
  rolloverSample: { id: string; firstName: string; lastName: string; matricule: string | null }[];
  rows: ImportRow[];
  rowsCount: number;
  /** E-books: files of the ZIP no row names (the first 200). */
  unlistedFiles: string[];
  unlistedCount: number;
}

export interface ImportReportRow {
  index: number;
  line: number;
  result: ImportResult;
  /** The member's name, or the book's title. */
  name: string;
  matricule: string | null;
  email: string | null;
  memberId: string | null;
  bookId: string | null;
  isbn: string | null;
  authors: string | null;
  /** E-books: the file's path in the ZIP. */
  file: string | null;
  code: string | null;
  text: string | null;
  value: string | null;
}

export interface ImportCredential {
  memberId: string;
  firstName: string;
  lastName: string;
  matricule: string | null;
  email: string | null;
  category: MemberCategory;
  unit: string | null;
  level: string | null;
  password: string;
  expiresAt: string | null;
}

const SUMMARY = gql`
  fragment ImportSummaryFields on ImportJob {
    id
    kind
    status
    fileName
    createdAt
    startedAt
    finishedAt
    total
    processed
    created
    updated
    skipped
    failed
    deactivated
    hasCredentials
    createdBy { id firstName lastName }
  }
`;

const JOB = gql`
  fragment ImportJobFields on ImportJob {
    ...ImportSummaryFields
    sheetNames
    sheet
    headerRow
    topRows
    topLines
    rowCount
    excludedCount
    error
    columns { index letter heading field samples }
    options { category passwordMode passwordPattern rollover }
    bookOptions { rowsAre copies }
    ebookOptions { access watermark }
    archive { name size files list }
  }
  ${SUMMARY}
`;

export const IMPORT_JOBS = gql`
  query ImportJobs {
    importJobs(take: 30) { ...ImportSummaryFields }
  }
  ${SUMMARY}
`;

export const IMPORT_JOB = gql`
  query ImportJob($id: ID!) {
    importJob(id: $id) { ...ImportJobFields }
  }
  ${JOB}
`;

export const IMPORT_PREVIEW = gql`
  query ImportPreview($id: ID!, $outcome: ImportOutcome, $skip: Int, $take: Int) {
    importPreview(id: $id) {
      create
      update
      unchanged
      error
      excluded
      passwordStrength
      passwordExample
      rolloverCount
      rolloverSample { id firstName lastName matricule }
      rows(outcome: $outcome, skip: $skip, take: $take) {
        index
        line
        outcome
        cells
        firstName
        lastName
        matricule
        email
        category
        memberId
        book { title isbn authors categories copies bookId file label }
        changes
        messages { field severity code text value }
      }
      rowsCount(outcome: $outcome)
      unlistedFiles
      unlistedCount
    }
  }
`;

export const IMPORT_REPORT = gql`
  query ImportReport($id: ID!, $result: ImportResult, $skip: Int, $take: Int) {
    importReport(id: $id, result: $result, skip: $skip, take: $take) {
      index
      line
      result
      name
      matricule
      email
      memberId
      bookId
      isbn
      authors
      file
      code
      text
      value
    }
  }
`;

export const IMPORT_CREDENTIALS = gql`
  query ImportCredentials($id: ID!) {
    importCredentials(id: $id) {
      memberId
      firstName
      lastName
      matricule
      email
      category
      unit
      level
      password
      expiresAt
    }
  }
`;

export const CHOOSE_IMPORT_SHEET = gql`
  mutation ChooseImportSheet($id: ID!, $sheet: Int!, $headerRow: Int!) {
    chooseImportSheet(id: $id, sheet: $sheet, headerRow: $headerRow) { ...ImportJobFields }
  }
  ${JOB}
`;

export const MAP_IMPORT_COLUMNS = gql`
  mutation MapImportColumns(
    $id: ID!
    $mapping: [String]!
    $options: MemberImportOptionsInput
    $bookOptions: BookImportOptionsInput
    $ebookOptions: EbookImportOptionsInput
  ) {
    mapImportColumns(id: $id, mapping: $mapping, options: $options, bookOptions: $bookOptions, ebookOptions: $ebookOptions) {
      id
      columns { index letter heading field samples }
      options { category passwordMode passwordPattern rollover }
      bookOptions { rowsAre copies }
      ebookOptions { access watermark }
    }
  }
`;

export const EDIT_IMPORT_ROW = gql`
  mutation EditImportRow($id: ID!, $index: Int!, $cells: [ImportCellInput!], $excluded: Boolean) {
    editImportRow(id: $id, index: $index, cells: $cells, excluded: $excluded) {
      id
      excludedCount
      columns { index letter heading field samples }
    }
  }
`;

export const START_IMPORT = gql`
  mutation StartImport($id: ID!, $confirmRollover: Boolean) {
    startImport(id: $id, confirmRollover: $confirmRollover) { ...ImportJobFields }
  }
  ${JOB}
`;

export const FORGET_IMPORT_CREDENTIALS = gql`
  mutation ForgetImportCredentials($id: ID!) {
    forgetImportCredentials(id: $id) { id hasCredentials }
  }
`;

export const DELETE_IMPORT = gql`
  mutation DeleteImport($id: ID!) {
    deleteImport(id: $id)
  }
`;
