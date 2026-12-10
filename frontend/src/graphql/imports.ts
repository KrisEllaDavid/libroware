import { gql } from "@apollo/client";
import type { MemberCategory } from "../types";

/*
 * The import centre (admins only). Files go up and come down over plain HTTP
 * (utils/importFiles.ts); everything else is here.
 */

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

/** The parts a password rule can use. */
export const PASSWORD_PARTS = ["MATRICULE", "LASTNAME", "FIRSTNAME", "INITIALS", "BIRTHYEAR", "YEAR", "RANDOM4"] as const;

export interface ImportColumn {
  index: number;
  letter: string;
  heading: string;
  field: MemberField | null;
  samples: string[];
}

export interface MemberImportOptions {
  category: MemberCategory;
  passwordMode: PasswordMode;
  passwordPattern: string;
  rollover: boolean;
}

export interface ImportSummary {
  id: string;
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
  options: MemberImportOptions;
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
  firstName: string;
  lastName: string;
  matricule: string | null;
  email: string | null;
  category: MemberCategory;
  memberId: string | null;
  changes: MemberField[];
  messages: ImportMessage[];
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
}

export interface ImportReportRow {
  index: number;
  line: number;
  result: ImportResult;
  name: string;
  matricule: string | null;
  email: string | null;
  memberId: string | null;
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
        changes
        messages { field severity code text value }
      }
      rowsCount(outcome: $outcome)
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
  mutation MapImportColumns($id: ID!, $mapping: [String]!, $options: MemberImportOptionsInput!) {
    mapImportColumns(id: $id, mapping: $mapping, options: $options) {
      id
      columns { index letter heading field samples }
      options { category passwordMode passwordPattern rollover }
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
