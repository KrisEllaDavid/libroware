import type { Fine } from "@prisma/client";
import type { DbTx } from "../../db.js";
import { getInstitution } from "../../services/institution.js";
import {
  type Ctx,
  type Page,
  page,
  requireSelfOrStaff,
  requireStaff,
  requireUser,
  userError,
} from "../context.js";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Whole days late, rounded up; 0 when returned on time. */
export function daysOverdue(dueDate: Date, returnedAt: Date): number {
  const late = returnedAt.getTime() - dueDate.getTime();
  return late > 0 ? Math.ceil(late / MS_PER_DAY) : 0;
}

/**
 * Records (or updates) the fine for a late return, if the institution
 * charges fines at all (Settings → Library rules), at its current daily rate.
 *
 * Decided from the dates alone. It used to check the loan's status too, but it
 * was called after the loan had already been marked RETURNED, so it never
 * issued a fine at all.
 */
export async function recordLateFine(
  prisma: DbTx,
  borrow: { id: string; userId: string; dueDate: Date },
  returnedAt: Date,
): Promise<Fine | null> {
  const days = daysOverdue(borrow.dueDate, returnedAt);
  if (days === 0) return null;

  const { finesEnabled, fineRatePerDay: dailyRate } = await getInstitution(prisma);
  if (!finesEnabled) return null;

  const amount = days * dailyRate;
  return prisma.fine.upsert({
    where: { borrowId: borrow.id },
    update: { daysOverdue: days, amount, dailyRate },
    create: { borrowId: borrow.id, userId: borrow.userId, amount, dailyRate, daysOverdue: days },
  });
}

export const fineResolvers = {
  Query: {
    fine: async (_: unknown, { borrowId }: { borrowId: string }, ctx: Ctx) => {
      requireUser(ctx);
      const fine = await ctx.prisma.fine.findUnique({ where: { borrowId }, include: { borrow: true } });
      if (fine) requireSelfOrStaff(ctx, fine.userId);
      return fine;
    },

    userFines: (_: unknown, args: Page & { userId: string }, ctx: Ctx) => {
      requireSelfOrStaff(ctx, args.userId);
      return ctx.prisma.fine.findMany({
        where: { userId: args.userId },
        ...page(args, 20),
        orderBy: { createdAt: "desc" },
        include: { borrow: { include: { book: true } } },
      });
    },

    allFines: (_: unknown, args: Page & { waived?: boolean | null }, ctx: Ctx) => {
      requireStaff(ctx);
      return ctx.prisma.fine.findMany({
        where: args.waived != null ? { waived: args.waived } : {},
        ...page(args, 20),
        orderBy: { createdAt: "desc" },
        include: { borrow: { include: { book: true, user: true } } },
      });
    },
  },

  Mutation: {
    waiveFine: async (_: unknown, { borrowId }: { borrowId: string }, ctx: Ctx) => {
      const { userId } = requireStaff(ctx);
      const fine = await ctx.prisma.fine.findUnique({ where: { borrowId } });
      if (!fine) throw userError("Fine not found");
      return ctx.prisma.fine.update({
        where: { borrowId },
        data: { waived: true, waivedBy: userId, waivedAt: new Date() },
        include: { borrow: true },
      });
    },

    markFinePaid: async (_: unknown, { borrowId }: { borrowId: string }, ctx: Ctx) => {
      requireStaff(ctx);
      const fine = await ctx.prisma.fine.findUnique({ where: { borrowId } });
      if (!fine) throw userError("Fine not found");
      return ctx.prisma.fine.update({
        where: { borrowId },
        data: { paidAt: new Date() },
        include: { borrow: true },
      });
    },
  },

  Fine: {
    borrow: (parent: Fine & { borrow?: unknown }, _: unknown, ctx: Ctx) =>
      parent.borrow ?? ctx.prisma.borrow.findUnique({ where: { id: parent.borrowId } }),
  },
};
