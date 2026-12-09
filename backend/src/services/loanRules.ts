/**
 * Loan rules per member category: how long a loan lasts, how many books one
 * person may hold, and how often a loan may be renewed.
 *
 * One row per category, inserted by the migration. Read on every loan, so
 * cached in memory like the institution's settings; every write goes through
 * this module, which drops the cache.
 */

import type { BorrowStatus, LoanRule, MemberCategory } from "@prisma/client";
import type { DbTx } from "../db.js";
import { userError } from "../graphql/context.js";

/** Loans that count against how many books someone may hold: requests waiting for approval included. */
export const HELD_STATUSES: BorrowStatus[] = ["PENDING_APPROVAL", "BORROWED", "OVERDUE"];

export const LIMITS = {
  loanDays: { min: 1, max: 365 },
  maxLoans: { min: 0, max: 100 },
  maxRenewals: { min: 0, max: 20 },
} as const;

const DEFAULTS: Record<MemberCategory, Omit<LoanRule, "category" | "updatedAt">> = {
  STUDENT: { loanDays: 14, maxLoans: 3, maxRenewals: 1 },
  TEACHER: { loanDays: 30, maxLoans: 10, maxRenewals: 2 },
  STAFF: { loanDays: 21, maxLoans: 5, maxRenewals: 1 },
  VISITOR: { loanDays: 7, maxLoans: 1, maxRenewals: 0 },
};
const ORDER: MemberCategory[] = ["STUDENT", "TEACHER", "STAFF", "VISITOR"];

let cached: Map<MemberCategory, LoanRule> | null = null;

export async function getLoanRules(prisma: DbTx): Promise<LoanRule[]> {
  if (!cached) {
    const rows = await prisma.loanRule.findMany();
    const map = new Map(rows.map((row) => [row.category, row]));
    // The migration inserts every category; a missing row falls back to the defaults.
    for (const category of ORDER) {
      if (!map.has(category)) map.set(category, { category, ...DEFAULTS[category], updatedAt: new Date(0) });
    }
    cached = map;
  }
  return ORDER.map((category) => cached!.get(category)!);
}

export async function getLoanRule(prisma: DbTx, category: MemberCategory): Promise<LoanRule> {
  return (await getLoanRules(prisma)).find((rule) => rule.category === category)!;
}

export function forgetLoanRules(): void {
  cached = null;
}

export interface LoanRuleInput {
  category: MemberCategory;
  loanDays: number;
  maxLoans: number;
  maxRenewals: number;
}

const LABELS = {
  loanDays: "The loan period",
  maxLoans: "The number of books",
  maxRenewals: "The number of renewals",
};

/** Checks every rule; throws a user error on the first one out of range. */
export function checkLoanRules(rules: LoanRuleInput[]): LoanRuleInput[] {
  const seen = new Set<MemberCategory>();
  for (const rule of rules) {
    if (seen.has(rule.category)) throw userError("Each category can have only one set of loan rules");
    seen.add(rule.category);
    for (const key of ["loanDays", "maxLoans", "maxRenewals"] as const) {
      const value = rule[key];
      const { min, max } = LIMITS[key];
      if (!Number.isInteger(value) || value < min || value > max) {
        throw userError(`${LABELS[key]} must be a whole number from ${min} to ${max}`);
      }
    }
  }
  return rules;
}

/**
 * Saves checked rules, inside the caller's transaction. Call forgetLoanRules()
 * once it commits. Update or create, not upsert, so the audit log records it.
 */
export async function saveLoanRules(prisma: DbTx, rules: LoanRuleInput[]): Promise<void> {
  for (const { category, loanDays, maxLoans, maxRenewals } of rules) {
    const data = { loanDays, maxLoans, maxRenewals };
    if (await prisma.loanRule.findUnique({ where: { category } })) {
      await prisma.loanRule.update({ where: { category }, data });
    } else {
      await prisma.loanRule.create({ data: { category, ...data } });
    }
  }
}

/** The end of the day `days` from `from`: a loan is due by closing, not to the minute. */
export function dueAfter(days: number, from = new Date()): Date {
  const due = new Date(from);
  due.setDate(due.getDate() + days);
  due.setHours(23, 59, 59, 999);
  return due;
}
