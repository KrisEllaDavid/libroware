import type { Institution, Prisma } from "@prisma/client";
import { getInstitution, updateInstitution } from "../../services/institution.js";
import { type Ctx, requireAdmin, userError } from "../context.js";

interface LibraryRulesInput {
  finesEnabled?: boolean | null;
  fineRatePerDay?: number | null;
  currency?: string | null;
  reservationHoldHours?: number | null;
}

const MAX_HOLD_HOURS = 24 * 30;

function isKnownCurrency(code: string): boolean {
  try {
    return Intl.supportedValuesOf("currency").includes(code);
  } catch {
    // Older runtimes without supportedValuesOf: accept anything Intl can format.
    try {
      new Intl.NumberFormat("en", { style: "currency", currency: code });
      return true;
    } catch {
      return false;
    }
  }
}

function libraryRules(input: LibraryRulesInput): Prisma.InstitutionUpdateInput {
  const data: Prisma.InstitutionUpdateInput = {};

  if (input.finesEnabled != null) data.finesEnabled = input.finesEnabled;

  if (input.fineRatePerDay != null) {
    if (!Number.isFinite(input.fineRatePerDay) || input.fineRatePerDay < 0) {
      throw userError("The daily fine must be zero or more");
    }
    data.fineRatePerDay = input.fineRatePerDay;
  }

  if (input.currency != null) {
    const code = input.currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code) || !isKnownCurrency(code)) {
      throw userError("Unknown currency code");
    }
    data.currency = code;
  }

  if (input.reservationHoldHours != null) {
    const hours = input.reservationHoldHours;
    if (!Number.isInteger(hours) || hours < 1 || hours > MAX_HOLD_HOURS) {
      throw userError(`The pickup window must be between 1 and ${MAX_HOLD_HOURS} hours`);
    }
    data.reservationHoldHours = hours;
  }

  return data;
}

export const institutionResolvers = {
  Query: {
    institution: (_: unknown, __: unknown, ctx: Ctx) => getInstitution(ctx.prisma),
  },

  Mutation: {
    updateLibraryRules: (_: unknown, { input }: { input: LibraryRulesInput }, ctx: Ctx) => {
      requireAdmin(ctx);
      return updateInstitution(ctx.prisma, libraryRules(input));
    },
  },

  Institution: {
    configured: (parent: Institution) => parent.setupCompletedAt !== null,
    // The logo upload arrives with the branding settings; until then there is none.
    logoUrl: (parent: Institution) =>
      parent.logoUpdatedAt ? `/files/branding/logo.png?v=${parent.logoUpdatedAt.getTime()}` : null,
  },
};
