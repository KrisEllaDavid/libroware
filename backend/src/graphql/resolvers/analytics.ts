import type { Prisma } from "@prisma/client";
import { type Ctx, type Page, page, requireAdmin, requireStaff } from "../context.js";

const DAY_MS = 24 * 60 * 60 * 1000;

interface AuditFilter {
  model?: string | null;
  action?: string | null;
  userId?: string | null;
}

function auditWhere(filter: AuditFilter): Prisma.AuditLogWhereInput {
  return {
    ...(filter.model && { model: filter.model }),
    ...(filter.action && { action: filter.action }),
    ...(filter.userId && { userId: filter.userId }),
  };
}

export const analyticsResolvers = {
  Query: {
    /** Every dashboard KPI in one round trip. */
    dashboardStats: async (_: unknown, __: unknown, ctx: Ctx) => {
      requireStaff(ctx);
      const { prisma } = ctx;
      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

      const [
        bookAgg,
        totalUsers,
        activeUsers,
        totalBorrows,
        borrowsThisMonth,
        overdueBooks,
        totalReservations,
        outstanding,
        collected,
        waived,
      ] = await Promise.all([
        prisma.book.aggregate({
          where: { deletedAt: null },
          _sum: { quantity: true, available: true },
          _count: { id: true },
        }),
        prisma.user.count({ where: { deletedAt: null } }),
        prisma.user.count({
          where: {
            deletedAt: null,
            borrowedBooks: { some: { borrowedAt: { gte: new Date(Date.now() - 30 * DAY_MS) } } },
          },
        }),
        prisma.borrow.count(),
        prisma.borrow.count({ where: { borrowedAt: { gte: monthStart } } }),
        prisma.borrow.count({ where: { status: "OVERDUE" } }),
        prisma.reservation.count({ where: { status: "PENDING" } }),
        prisma.fine.aggregate({ _sum: { amount: true }, where: { waived: false, paidAt: null } }),
        prisma.fine.aggregate({ _sum: { amount: true }, where: { paidAt: { not: null } } }),
        prisma.fine.aggregate({ _sum: { amount: true }, where: { waived: true } }),
      ]);

      const available = bookAgg._sum.available ?? 0;
      return {
        totalBooks: bookAgg._count.id,
        availableBooks: available,
        borrowedBooks: (bookAgg._sum.quantity ?? 0) - available,
        overdueBooks,
        totalUsers,
        activeUsers,
        totalBorrows,
        borrowsThisMonth,
        totalReservations,
        outstandingFines: outstanding._sum.amount ?? 0,
        collectedFines: collected._sum.amount ?? 0,
        waivedFines: waived._sum.amount ?? 0,
      };
    },

    /** Loans and returns per calendar month, oldest first. */
    borrowTrends: async (_: unknown, { months }: { months?: number | null }, ctx: Ctx) => {
      requireStaff(ctx);
      const count = Math.min(36, Math.max(1, months ?? 12));
      const now = new Date();

      return Promise.all(
        Array.from({ length: count }, async (_unused, index) => {
          const offset = count - 1 - index;
          const start = new Date(now.getFullYear(), now.getMonth() - offset, 1);
          const end = new Date(now.getFullYear(), now.getMonth() - offset + 1, 1);
          const [borrows, returns] = await Promise.all([
            ctx.prisma.borrow.count({ where: { borrowedAt: { gte: start, lt: end } } }),
            ctx.prisma.borrow.count({ where: { returnedAt: { gte: start, lt: end } } }),
          ]);
          return {
            month: start.toLocaleString("default", { month: "short", year: "2-digit" }),
            borrows,
            returns,
          };
        }),
      );
    },

    topBorrowedBooks: async (_: unknown, { take }: { take?: number | null }, ctx: Ctx) => {
      requireStaff(ctx);
      const grouped = await ctx.prisma.borrow.groupBy({
        by: ["bookId"],
        _count: { bookId: true },
        orderBy: { _count: { bookId: "desc" } },
        take: Math.min(50, Math.max(1, take ?? 10)),
      });
      if (grouped.length === 0) return [];

      const books = await ctx.prisma.book.findMany({
        where: { id: { in: grouped.map((g) => g.bookId) } },
        select: { id: true, title: true },
      });
      const titles = new Map(books.map((b) => [b.id, b.title]));

      return grouped.map((g) => ({
        bookId: g.bookId,
        title: titles.get(g.bookId) ?? "Unknown",
        count: g._count.bookId,
      }));
    },

    auditLogs: async (_: unknown, args: Page & AuditFilter, ctx: Ctx) => {
      requireAdmin(ctx);
      const logs = await ctx.prisma.auditLog.findMany({
        where: auditWhere(args),
        ...page(args, 50),
        orderBy: { createdAt: "desc" },
      });

      // One query for every actor instead of one per row. Deleted users still
      // resolve, so the actor column never goes blank.
      const actorIds = [...new Set(logs.map((l) => l.userId).filter((id): id is string => !!id))];
      const actors = actorIds.length
        ? await ctx.prisma.user.findMany({ where: { id: { in: actorIds } } })
        : [];
      const actorById = new Map(actors.map((a) => [a.id, a]));

      return logs.map((log) => ({
        ...log,
        user: log.userId ? (actorById.get(log.userId) ?? null) : null,
      }));
    },

    auditLogCount: (_: unknown, args: AuditFilter, ctx: Ctx) => {
      requireAdmin(ctx);
      return ctx.prisma.auditLog.count({ where: auditWhere(args) });
    },

    categoryBorrowStats: async (_: unknown, __: unknown, ctx: Ctx) => {
      requireStaff(ctx);
      // Counted in the database rather than by loading every loan into memory.
      const rows = await ctx.prisma.$queryRaw<{ category: string; count: bigint }[]>`
        SELECT c."name" AS category, COUNT(*) AS count
        FROM "Borrow" b
        JOIN "_BookToCategory" bc ON bc."A" = b."bookId"
        JOIN "Category" c ON c."id" = bc."B"
        GROUP BY c."name"
        ORDER BY count DESC`;
      return rows.map((r) => ({ category: r.category, count: Number(r.count) }));
    },
  },
};
