/**
 * The institution's settings: identity, branding and library rules.
 *
 * One row (id 1), created by its migration. Read on almost every request that
 * touches circulation, so it is cached in memory; every write goes through
 * this module, which drops the cache. One API process per installation keeps
 * that simple (a restore restarts the API, which clears it too).
 */

import type { Institution, Prisma } from "@prisma/client";
import type { DbTx } from "../db.js";

export const INSTITUTION_ID = 1;

let cached: Institution | null = null;

export async function getInstitution(prisma: DbTx): Promise<Institution> {
  if (cached) return cached;
  // The migration inserts the row; upsert anyway so a hand-cleared table
  // cannot take the whole API down.
  cached = await prisma.institution.upsert({
    where: { id: INSTITUTION_ID },
    create: { id: INSTITUTION_ID },
    update: {},
  });
  return cached;
}

/** Drops the cached row, after a write made outside updateInstitution (a transaction). */
export function forgetInstitution(): void {
  cached = null;
}

export async function updateInstitution(
  prisma: DbTx,
  data: Prisma.InstitutionUpdateInput,
): Promise<Institution> {
  cached = null;
  const updated = await prisma.institution.update({ where: { id: INSTITUTION_ID }, data });
  cached = updated;
  return updated;
}

/** An amount in the institution's currency, e.g. "1 500 FCFA". */
export function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("fr-FR", { style: "currency", currency }).format(amount);
  } catch {
    return `${amount.toLocaleString("fr-FR")} ${currency}`;
  }
}
