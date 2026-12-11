/**
 * What differs between kinds of import before their rows are planned: the
 * fields a column can fill, how headings are recognised, and the options a
 * new import starts with.
 */

import type { ImportKind } from "@prisma/client";
import { DEFAULT_BOOK_OPTIONS, isBookField, looksLikeBookHeading, suggestBookMapping } from "./books.js";
import { DEFAULT_EBOOK_OPTIONS, isEbookField, looksLikeEbookHeading, suggestEbookMapping } from "./ebooks.js";
import { DEFAULT_OPTIONS, isMemberField, looksLikeHeading, suggestMapping } from "./members.js";

export interface KindRules {
  isField: (v: unknown) => boolean;
  looksLikeHeading: (cell: string) => boolean;
  suggestMapping: (headers: string[], memory: Map<string, string>) => (string | null)[];
  defaultOptions: object;
  /** What the list holds, as an error message names it ("... is not a field books are imported into"). */
  noun: string;
}

export const KINDS: Record<ImportKind, KindRules> = {
  MEMBERS: {
    isField: isMemberField,
    looksLikeHeading,
    suggestMapping,
    defaultOptions: DEFAULT_OPTIONS,
    noun: "members",
  },
  BOOKS: {
    isField: isBookField,
    looksLikeHeading: looksLikeBookHeading,
    suggestMapping: suggestBookMapping,
    defaultOptions: DEFAULT_BOOK_OPTIONS,
    noun: "books",
  },
  EBOOKS: {
    isField: isEbookField,
    looksLikeHeading: looksLikeEbookHeading,
    suggestMapping: suggestEbookMapping,
    defaultOptions: DEFAULT_EBOOK_OPTIONS,
    noun: "e-books",
  },
};
