/**
 * Which column holds what, from the headings of a list: shared by every kind
 * of import. Each kind names its fields and the headings each goes by, in
 * English and French, as normaliseHeading gives them.
 */

import { normaliseHeading } from "./read.js";

/** How well a heading names a field: 3 exactly, 1 when it contains one of its names, else 0. */
function headingScore(heading: string, names: string[]): { score: number; length: number } {
  let best = { score: 0, length: 0 };
  for (const name of names) {
    if (heading === name) return { score: 3, length: name.length };
    // Short names ("id", "tel", "nom") only count on their own.
    if (name.length >= 4 && ` ${heading} `.includes(` ${name} `) && name.length > best.length) {
      best = { score: 1, length: name.length };
    }
  }
  return best;
}

export interface Headings<F extends string> {
  fields: readonly F[];
  names: Record<F, string[]>;
}

/** Whether a cell reads as a column heading: to find the heading row. */
export function looksLikeHeadingOf<F extends string>({ fields, names }: Headings<F>) {
  return (cell: string): boolean => {
    const heading = normaliseHeading(cell);
    return fields.some((field) => headingScore(heading, names[field]).score > 0);
  };
}

/**
 * A field for each column: what the admin chose last time for that heading,
 * else the best-named field. Each field goes to one column at most.
 */
export function suggestFields<F extends string>(
  { fields, names }: Headings<F>,
  headers: string[],
  memory: Map<string, string>,
): (F | null)[] {
  const isField = (v: string): v is F => fields.includes(v as F);
  const mapping: (F | null)[] = headers.map(() => null);
  const taken = new Set<F>();
  const decided = new Set<number>();
  headers.forEach((header, column) => {
    const remembered = memory.get(normaliseHeading(header));
    if (remembered === undefined) return;
    decided.add(column);
    if (isField(remembered) && !taken.has(remembered)) {
      mapping[column] = remembered;
      taken.add(remembered);
    }
  });
  const candidates: { column: number; field: F; score: number; length: number }[] = [];
  headers.forEach((header, column) => {
    if (decided.has(column)) return;
    const heading = normaliseHeading(header);
    for (const field of fields) {
      const { score, length } = headingScore(heading, names[field]);
      if (score) candidates.push({ column, field, score, length });
    }
  });
  candidates.sort((a, b) => b.score - a.score || b.length - a.length || a.column - b.column);
  for (const c of candidates) {
    if (mapping[c.column] || taken.has(c.field)) continue;
    mapping[c.column] = c.field;
    taken.add(c.field);
  }
  return mapping;
}
