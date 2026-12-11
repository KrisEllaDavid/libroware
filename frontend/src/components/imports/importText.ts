import type { TFunction } from "i18next";
import type { ImportField, ImportOutcome, ImportResult, ImportStatus } from "../../graphql/imports";
import type { TagTone } from "../ui";

/** What a column fills, in the admin's language. */
export const fieldLabel = (t: TFunction, field: ImportField) => t(`imports.fields.${field}`, { defaultValue: field });

/**
 * A row's message in the admin's language. The API sends a stable code, an
 * English text (used when a code is new to this screen) and, for some, the
 * value at fault.
 */
export const messageText = (
  t: TFunction,
  m: { code: string | null; text: string | null; value?: string | null; field?: string | null },
) => {
  if (!m.code) return m.text ?? "";
  // Some codes read differently by field (a missing last name, missing first names).
  const keys = m.field ? [`imports.codes.${m.code}_${m.field}`, `imports.codes.${m.code}`] : [`imports.codes.${m.code}`];
  return t(keys, { defaultValue: m.text ?? m.code, value: m.value ?? "" });
};

export const STATUS_TONE: Record<ImportStatus, TagTone> = {
  DRAFT: "warning",
  RUNNING: "info",
  DONE: "brand",
  FAILED: "danger",
};

export const OUTCOME_TONE: Record<ImportOutcome, TagTone> = {
  CREATE: "brand",
  UPDATE: "info",
  UNCHANGED: "neutral",
  ERROR: "danger",
  EXCLUDED: "neutral",
};

export const RESULT_TONE: Record<ImportResult, TagTone> = {
  CREATED: "brand",
  UPDATED: "info",
  UNCHANGED: "neutral",
  EXCLUDED: "neutral",
  FAILED: "danger",
};

/** The language files come down in: the admin's, French or English. */
export const fileLanguage = (language: string): "en" | "fr" => (language.startsWith("fr") ? "fr" : "en");
