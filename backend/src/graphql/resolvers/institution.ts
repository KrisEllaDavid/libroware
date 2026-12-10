import { createHash, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import type { Institution, InstitutionType, Prisma, User } from "@prisma/client";
import { config, normaliseSetupCode } from "../../config.js";
import type { DbTx } from "../../db.js";
import {
  type StructureInput,
  checkStructure,
  forgetStructure,
  saveStructure,
} from "../../services/academicStructure.js";
import { setupPerAddress, tooManyAttempts } from "../../services/attempts.js";
import { logoUrl, removeLogo, setLogo } from "../../services/branding.js";
import { bytesFromDataUrl } from "../../services/images.js";
import {
  type LoanRuleInput,
  checkLoanRules,
  forgetLoanRules,
  getLoanRules,
  saveLoanRules,
} from "../../services/loanRules.js";
import {
  INSTITUTION_ID,
  forgetInstitution,
  getInstitution,
  updateInstitution,
} from "../../services/institution.js";
import { type Ctx, forbidden, requireAdmin, userError } from "../context.js";
import { EMAIL_REGEX, checkPassword, startSession } from "./user.js";

interface LibraryRulesInput {
  finesEnabled?: boolean | null;
  fineRatePerDay?: number | null;
  currency?: string | null;
  reservationHoldHours?: number | null;
  initialPasswordDays?: number | null;
  loanRules?: LoanRuleInput[] | null;
}

interface InstitutionProfileInput {
  name: string;
  shortName?: string | null;
  type?: InstitutionType | null;
  address?: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  primaryColor?: string | null;
  accentColor?: string | null;
  defaultLanguage?: string | null;
}

interface SetupAdminInput {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
}

interface CompleteSetupInput {
  setupCode?: string | null;
  profile: InstitutionProfileInput;
  rules: LibraryRulesInput;
  admin?: SetupAdminInput | null;
  structure?: StructureInput | null;
}

const MAX_HOLD_HOURS = 24 * 30;
const MAX_PASSWORD_DAYS = 365;
const LANGUAGES = ["fr", "en"];
const HEX_COLOUR = /^#[0-9a-f]{6}$/i;

// ── Validation ──────────────────────────────────────────────────────────────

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

  if (input.initialPasswordDays != null) {
    const days = input.initialPasswordDays;
    if (!Number.isInteger(days) || days < 1 || days > MAX_PASSWORD_DAYS) {
      throw userError(`A first password lasts between 1 and ${MAX_PASSWORD_DAYS} days`);
    }
    data.initialPasswordDays = days;
  }

  return data;
}

/** Trimmed text; too long is an error, blank is "". */
function text(value: string | null | undefined, max: number, label: string): string {
  const clean = (value ?? "").trim().replace(/\s+/g, " ");
  if (clean.length > max) throw userError(`${label} is too long (${max} characters at most)`);
  return clean;
}

/** Left out: unchanged (undefined). Blank: cleared (null). */
function optional(value: string | null | undefined, max: number, label: string): string | null | undefined {
  return value === undefined ? undefined : text(value, max, label) || null;
}

function website(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  const raw = text(value, 300, "The website");
  if (!raw) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
    return url.toString();
  } catch {
    throw userError("The website is not a valid address");
  }
}

function colour(value: string | null | undefined, label: string): string | undefined {
  if (value == null) return undefined;
  if (!HEX_COLOUR.test(value.trim())) throw userError(`${label} must be a colour like #1F7454`);
  return value.trim().toUpperCase();
}

function profile(input: InstitutionProfileInput): Prisma.InstitutionUpdateInput {
  const name = text(input.name, 200, "The name");
  if (name.length < 2) throw userError("Enter the institution's name");

  const email = optional(input.email, 200, "The email address");
  if (email && !EMAIL_REGEX.test(email)) throw userError("Invalid email format");

  const language = input.defaultLanguage?.trim().toLowerCase();
  if (language != null && !LANGUAGES.includes(language)) throw userError("The language must be fr or en");

  const primaryColor = colour(input.primaryColor, "The main colour");
  const accentColor = colour(input.accentColor, "The accent colour");

  return {
    name,
    shortName: input.shortName === undefined ? undefined : text(input.shortName, 30, "The short name"),
    ...(input.type != null && { type: input.type }),
    address: optional(input.address, 300, "The address"),
    email,
    phone: optional(input.phone, 50, "The phone number"),
    website: website(input.website),
    ...(primaryColor && { primaryColor }),
    ...(accentColor && { accentColor }),
    ...(language != null && { defaultLanguage: language }),
  };
}

// ── First-run setup ─────────────────────────────────────────────────────────

const countAdmins = (prisma: DbTx) => prisma.user.count({ where: { role: "ADMIN", deletedAt: null } });

function noSetupCode() {
  return forbidden(
    "This server has no setup code. Set SETUP_CODE in its .env file and restart it, " +
      "or create an administrator with the create-user script.",
  );
}

/** Compared as hashes, so the time taken says nothing about how much matched. */
function setupCodeMatches(given: string | null | undefined): boolean {
  const expected = config.setupCode;
  const actual = normaliseSetupCode(given);
  if (!expected || !actual) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(actual), digest(expected));
}

/** Throttled per address; a right code gives its attempt back. */
function checkSetupCode(ctx: Ctx, code: string | null | undefined): void {
  if (!config.setupCode) throw noSetupCode();
  if (!setupPerAddress.take(ctx.ip)) throw tooManyAttempts();
  if (!setupCodeMatches(code)) throw userError("That setup code is not right");
  setupPerAddress.release(ctx.ip);
}

async function completeSetup(ctx: Ctx, input: CompleteSetupInput) {
  const data = { ...profile(input.profile), ...libraryRules(input.rules) };
  const loanRules = input.rules.loanRules ? checkLoanRules(input.rules.loanRules) : null;
  // Checked now, before the code or password is looked at; saved in the transaction.
  if (input.structure) checkStructure(input.structure, { units: [], levels: [] });
  await getInstitution(ctx.prisma); // makes sure the row exists before it is locked

  // A fresh install proves it is the installer with the setup code and creates
  // the first administrator; an upgraded one already has an administrator, who
  // finishes setup signed in.
  let admin: { firstName: string; lastName: string; email: string; hash: string } | null = null;
  if ((await countAdmins(ctx.prisma)) === 0) {
    checkSetupCode(ctx, input.setupCode);
    if (!input.admin) throw userError("Create the administrator account");
    const email = input.admin.email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(email)) throw userError("Invalid email format");
    checkPassword(input.admin.password);
    const firstName = text(input.admin.firstName, 100, "The first name");
    const lastName = text(input.admin.lastName, 100, "The last name");
    if (!firstName || !lastName) throw userError("Enter the administrator's name");
    admin = { firstName, lastName, email, hash: await bcrypt.hash(input.admin.password, 10) };
  } else {
    requireAdmin(ctx, "Sign in as an administrator to finish setting up");
  }

  const { institution, user } = await ctx.prisma.$transaction(async (tx) => {
    // Two wizards finishing at once: the second waits here, then finds setup done.
    await tx.$queryRaw`SELECT 1 FROM "Institution" WHERE "id" = ${INSTITUTION_ID} FOR UPDATE`;
    const current = await tx.institution.findUniqueOrThrow({ where: { id: INSTITUTION_ID } });
    if (current.setupCompletedAt) throw forbidden("Setup is already complete");

    let user: User | null = null;
    if (admin) {
      if ((await countAdmins(tx)) > 0) {
        throw forbidden("An administrator already exists: sign in to finish setting up");
      }
      if (await tx.user.findUnique({ where: { email: admin.email } })) {
        throw userError("User already exists with this email");
      }
      user = await tx.user.create({
        data: {
          email: admin.email,
          password: admin.hash,
          firstName: admin.firstName,
          lastName: admin.lastName,
          role: "ADMIN",
          requiresPasswordChange: false,
        },
      });
    }

    if (loanRules) await saveLoanRules(tx, loanRules);
    if (input.structure) await saveStructure(tx, input.structure);
    const institution = await tx.institution.update({
      where: { id: INSTITUTION_ID },
      data: { ...data, setupCompletedAt: new Date() },
    });
    return { institution, user };
  }, { timeout: 30_000 });
  forgetInstitution();
  forgetLoanRules();
  forgetStructure();

  return { institution, auth: user ? startSession(ctx, user) : null };
}

// ── Resolvers ───────────────────────────────────────────────────────────────

export const institutionResolvers = {
  Query: {
    institution: (_: unknown, __: unknown, ctx: Ctx) => getInstitution(ctx.prisma),

    setupStatus: async (_: unknown, __: unknown, ctx: Ctx) => {
      const { setupCompletedAt } = await getInstitution(ctx.prisma);
      if (setupCompletedAt) return { configured: true, needsAdmin: false };
      return { configured: false, needsAdmin: (await countAdmins(ctx.prisma)) === 0 };
    },
  },

  Mutation: {
    /** Lets the wizard check the code on its first screen rather than its last. */
    verifySetupCode: async (_: unknown, { code }: { code: string }, ctx: Ctx) => {
      const { setupCompletedAt } = await getInstitution(ctx.prisma);
      if (setupCompletedAt) throw forbidden("Setup is already complete");
      checkSetupCode(ctx, code);
      return true;
    },

    completeSetup: (_: unknown, { input }: { input: CompleteSetupInput }, ctx: Ctx) =>
      completeSetup(ctx, input),

    updateInstitutionProfile: (_: unknown, { input }: { input: InstitutionProfileInput }, ctx: Ctx) => {
      requireAdmin(ctx);
      return updateInstitution(ctx.prisma, profile(input));
    },

    updateLibraryRules: async (_: unknown, { input }: { input: LibraryRulesInput }, ctx: Ctx) => {
      requireAdmin(ctx);
      const data = libraryRules(input);
      const loanRules = input.loanRules ? checkLoanRules(input.loanRules) : null;
      if (!loanRules) return updateInstitution(ctx.prisma, data);

      const institution = await ctx.prisma.$transaction(async (tx) => {
        await saveLoanRules(tx, loanRules);
        return tx.institution.update({ where: { id: INSTITUTION_ID }, data });
      });
      forgetInstitution();
      forgetLoanRules();
      return institution;
    },

    uploadLogo: async (_: unknown, { imageData }: { imageData: string }, ctx: Ctx) => {
      requireAdmin(ctx);
      return setLogo(ctx.prisma, bytesFromDataUrl(imageData));
    },

    removeLogo: async (_: unknown, __: unknown, ctx: Ctx) => {
      requireAdmin(ctx);
      return removeLogo(ctx.prisma);
    },
  },

  Institution: {
    configured: (parent: Institution) => parent.setupCompletedAt !== null,
    loanRules: (_: Institution, __: unknown, ctx: Ctx) => getLoanRules(ctx.prisma),
    logoUrl: (parent: Institution) => logoUrl(parent),
  },
};
