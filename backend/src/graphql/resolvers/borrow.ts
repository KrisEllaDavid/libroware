import type { Book, Borrow, BorrowStatus, Fine, MemberCategory, Prisma, User } from "@prisma/client";
import type { Db, DbTx } from "../../db.js";
import {
  type Ctx,
  type Page,
  forbidden,
  isStaff,
  page,
  requireSelfOrStaff,
  requireStaff,
  requireUser,
  userError,
} from "../context.js";
import { formatMoney, getInstitution } from "../../services/institution.js";
import { HELD_STATUSES, dueAfter, getLoanRule } from "../../services/loanRules.js";
import { recordLateFine } from "./fine.js";
import { createNotification, createNotificationsForStaff } from "./notification.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const PLURAL: Record<MemberCategory, string> = {
  STUDENT: "students",
  TEACHER: "teachers",
  STAFF: "staff",
  VISITOR: "visitors",
};

const withUserAndBook = { user: true, book: { include: { authors: true } } } as const;

type BorrowParent = Borrow & { user?: User; book?: Book; fine?: Fine | null };

interface BorrowCreateInput {
  userId: string;
  bookId: string;
  dueDate: string;
  note?: string | null;
}

interface BorrowUpdateInput {
  returnedAt?: string | null;
  status?: BorrowStatus | null;
  dueDate?: string | null;
}

/**
 * Reads a loan with its row locked until the transaction ends. Two requests on
 * the same loan (a double tap, an offline replay, two librarians) then take
 * turns, and the second sees what the first did instead of putting the same
 * copy back on the shelf twice.
 */
async function lockBorrow(tx: DbTx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM "Borrow" WHERE "id" = ${id} FOR UPDATE`;
  return tx.borrow.findUnique({ where: { id }, include: { book: true } });
}

/** Flips loans past their due date from BORROWED to OVERDUE (never touches pending requests). */
async function markOverdue(prisma: Db, where: Prisma.BorrowWhereInput = {}): Promise<void> {
  await prisma.borrow.updateMany({
    where: { ...where, status: "BORROWED", dueDate: { lt: new Date() } },
    data: { status: "OVERDUE" },
  });
}

interface BorrowFilter {
  status?: BorrowStatus | null;
  statuses?: BorrowStatus[] | null;
  search?: string | null;
}

/**
 * The staff lists' filters. Every word of the search must match somewhere:
 * the title, or the member's name, email or matricule ("Achebe Nkoulou").
 */
function borrowWhere({ status, statuses, search }: BorrowFilter): Prisma.BorrowWhereInput {
  const wanted = [...(statuses ?? []), ...(status ? [status] : [])];
  const words = search?.trim() ? search.trim().split(/\s+/).slice(0, 4) : [];
  const like = (word: string) => ({ contains: word, mode: "insensitive" as const });
  return {
    ...(wanted.length > 0 && { status: { in: wanted } }),
    ...(words.length > 0 && {
      AND: words.map((word) => ({
        OR: [
          { book: { title: like(word) } },
          { user: { firstName: like(word) } },
          { user: { lastName: like(word) } },
          { user: { email: like(word) } },
          { user: { matricule: like(word) } },
        ],
      })),
    }),
  };
}

const BORROW_ORDER = {
  NEWEST: { borrowedAt: "desc" },
  OLDEST: { borrowedAt: "asc" },
  DUE: { dueDate: "asc" },
} as const satisfies Record<string, Prisma.BorrowOrderByWithRelationInput>;

function parseFutureDate(value: string, pastMessage: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw userError("Invalid dueDate format");
  if (date <= new Date()) throw userError(pastMessage);
  return date;
}

export const borrowResolvers = {
  Query: {
    borrow: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireUser(ctx);
      await markOverdue(ctx.prisma, { id });
      const borrow = await ctx.prisma.borrow.findUnique({ where: { id }, include: withUserAndBook });
      // Only the borrower or staff may see a loan: it carries the borrower's details.
      if (borrow) requireSelfOrStaff(ctx, borrow.userId);
      return borrow;
    },

    borrows: async (
      _: unknown,
      args: Page & BorrowFilter & { order?: keyof typeof BORROW_ORDER | null },
      ctx: Ctx,
    ) => {
      requireStaff(ctx);
      await markOverdue(ctx.prisma);
      return ctx.prisma.borrow.findMany({
        where: borrowWhere(args),
        ...page(args, 10),
        // The id breaks ties, so pages never repeat or skip a loan.
        orderBy: [BORROW_ORDER[args.order ?? "NEWEST"], { id: "asc" }],
        include: withUserAndBook,
      });
    },

    userBorrows: async (
      _: unknown,
      args: Page & { userId: string; status?: BorrowStatus | null },
      ctx: Ctx,
    ) => {
      requireSelfOrStaff(ctx, args.userId);
      const { userId } = args;

      // Loans about to turn overdue, so the borrower can be told once.
      const turningOverdue = await ctx.prisma.borrow.findMany({
        where: { userId, status: "BORROWED", dueDate: { lt: new Date() } },
        include: { book: { select: { title: true } } },
      });
      await markOverdue(ctx.prisma, { userId });

      if (turningOverdue.length > 0) {
        const dayAgo = new Date(Date.now() - DAY_MS);
        for (const b of turningOverdue) {
          const alreadyNotified = await ctx.prisma.notification.findFirst({
            where: {
              userId,
              type: "OVERDUE_REMINDER",
              data: { path: ["borrowId"], equals: b.id },
              createdAt: { gt: dayAgo },
            },
          });
          if (!alreadyNotified) {
            await createNotification(ctx.prisma, {
              userId,
              type: "OVERDUE_REMINDER",
              title: "Book Overdue",
              message: `Your borrowed book "${b.book.title}" is now overdue. Please return it as soon as possible.`,
              link: "/dashboard",
              data: { borrowId: b.id, bookTitle: b.book.title },
            });
          }
        }
      }

      return ctx.prisma.borrow.findMany({
        where: { userId, ...(args.status && { status: args.status }) },
        ...page(args, 20),
        orderBy: { borrowedAt: "desc" },
        include: { book: { include: { authors: true } } },
      });
    },

    borrowsCount: async (_: unknown, args: BorrowFilter, ctx: Ctx) => {
      requireStaff(ctx);
      // Counted after late loans are marked, as the list beside it is.
      await markOverdue(ctx.prisma);
      return ctx.prisma.borrow.count({ where: borrowWhere(args) });
    },

    overdueBorrows: async (_: unknown, __: unknown, ctx: Ctx) => {
      requireStaff(ctx);
      await markOverdue(ctx.prisma);
      return ctx.prisma.borrow.findMany({
        where: { status: "OVERDUE" },
        orderBy: { dueDate: "asc" },
        include: withUserAndBook,
      });
    },
  },

  Mutation: {
    createBorrow: async (_: unknown, { input }: { input: BorrowCreateInput }, ctx: Ctx) => {
      const viewer = requireSelfOrStaff(ctx, input.userId, "Not authorized to borrow on behalf of another user");
      const dueDate = parseFutureDate(input.dueDate, "dueDate must be in the future");
      const staff = isStaff(viewer.role);

      return ctx.prisma.$transaction(async (tx) => {
        // One person's checkouts take turns, so two at once cannot both slip under the limit.
        await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${input.userId} FOR UPDATE`;
        const user = await tx.user.findUnique({ where: { id: input.userId } });
        if (!user || user.deletedAt) throw userError("User not found");
        if (user.inactiveAt) throw userError("This member's account is inactive. Reactivate it to lend them books.");

        // The rules of their category: how many books at once, and for how long.
        const rule = await getLoanRule(tx, user.category);
        const held = await tx.borrow.count({ where: { userId: user.id, status: { in: HELD_STATUSES } } });
        if (held >= rule.maxLoans) {
          if (rule.maxLoans === 0) {
            throw userError(staff ? `Loans are not open to ${PLURAL[user.category]}` : "Borrowing is not open to your category: ask at the desk");
          }
          throw userError(
            staff
              ? `${user.firstName} ${user.lastName} already has ${held} books, the most ${PLURAL[user.category]} may hold`
              : `You already have ${held} books out or requested, the most you may hold at once`,
          );
        }
        // Members choose a date within their loan period (a day's slack for time
        // zones); the desk may set any date.
        if (!staff && dueDate > dueAfter(rule.loanDays + 1)) {
          throw userError(`Choose a return date within ${rule.loanDays} days`);
        }

        const book = await tx.book.findUnique({ where: { id: input.bookId } });
        if (!book || book.deletedAt) throw userError("Book not found");
        if (book.format === "DIGITAL") throw userError("This is an e-book: open it from the catalogue to read it");

        // Conditional decrement: two requests racing for the last copy cannot
        // both succeed, which a read-then-write check allowed.
        const taken = await tx.book.updateMany({
          where: { id: book.id, available: { gt: 0 } },
          data: { available: { decrement: 1 } },
        });
        if (taken.count === 0) throw userError("Book is not available for borrowing");

        // Staff checkouts are immediate; a member's request waits for approval.
        const borrow = await tx.borrow.create({
          data: {
            user: { connect: { id: user.id } },
            book: { connect: { id: book.id } },
            dueDate,
            status: staff ? "BORROWED" : "PENDING_APPROVAL",
            ...(input.note && { note: input.note }),
          },
          include: withUserAndBook,
        });

        if (!staff) {
          const kind = dueDate.toDateString() === new Date().toDateString() ? "Read" : "Borrow";
          await createNotificationsForStaff(tx, {
            type: "BORROW_REQUEST",
            title: `New ${kind} Request`,
            message: `${user.firstName} ${user.lastName} requested to ${kind.toLowerCase()} "${book.title}"`,
            link: "/admin?tab=pending",
            data: {
              borrowId: borrow.id,
              bookTitle: book.title,
              userName: `${user.firstName} ${user.lastName}`,
            },
          });
        }
        return borrow;
      });
    },

    updateBorrow: async (_: unknown, { id, input }: { id: string; input: BorrowUpdateInput }, ctx: Ctx) => {
      requireStaff(ctx);
      const borrow = await ctx.prisma.borrow.findUnique({ where: { id } });
      if (!borrow) throw userError("Borrow record not found");

      const data: Prisma.BorrowUpdateInput = {};
      if (input.status != null) data.status = input.status;
      if (input.returnedAt !== undefined) {
        data.returnedAt = input.returnedAt ? new Date(input.returnedAt) : null;
      }
      if (input.dueDate != null) {
        data.dueDate = parseFutureDate(input.dueDate, "New due date must be in the future");
        // Extending an overdue loan puts it back in good standing.
        if (borrow.status === "OVERDUE" && input.status == null) data.status = "BORROWED";
        // A later date from the desk is a renewal too, and counts as one.
        if (data.dueDate > borrow.dueDate) data.renewals = { increment: 1 };
      }

      return ctx.prisma.borrow.update({ where: { id }, data, include: { user: true, book: true } });
    },

    /**
     * Renews a loan by the borrower's loan period, from its due date (or from
     * today, if that has passed). Members may renew their own loans while it is
     * not overdue, nobody is waiting for the book and renewals remain; the desk
     * may renew any loan.
     */
    renewBorrow: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      const viewer = requireUser(ctx);
      const staff = isStaff(viewer.role);
      return ctx.prisma.$transaction(async (tx) => {
        const borrow = await lockBorrow(tx, id);
        if (!borrow || (!staff && borrow.userId !== viewer.userId)) {
          if (!staff) throw forbidden();
          throw userError("Loan not found");
        }
        if (borrow.status === "PENDING_APPROVAL") throw userError("This request has not been approved yet");
        if (borrow.status === "RETURNED") throw userError("This book has already been returned");

        const user = await tx.user.findUniqueOrThrow({ where: { id: borrow.userId } });
        const rule = await getLoanRule(tx, user.category);
        const now = new Date();
        if (!staff) {
          if (borrow.dueDate < now) throw userError("This loan is overdue: return the book, or ask at the desk");
          if (borrow.renewals >= rule.maxRenewals) {
            throw userError(
              rule.maxRenewals === 0
                ? "Loans cannot be renewed in your category"
                : `This loan has been renewed ${borrow.renewals === 1 ? "once" : `${borrow.renewals} times`}, the most allowed`,
            );
          }
          const waiting = await tx.reservation.count({ where: { bookId: borrow.bookId, status: "PENDING" } });
          if (waiting > 0) throw userError("Someone is waiting for this book, so it cannot be renewed");
        }

        return tx.borrow.update({
          where: { id },
          data: {
            dueDate: dueAfter(rule.loanDays, borrow.dueDate > now ? borrow.dueDate : now),
            renewals: { increment: 1 },
            status: "BORROWED",
          },
          include: withUserAndBook,
        });
      });
    },

    approveBorrow: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireStaff(ctx);
      return ctx.prisma.$transaction(async (tx) => {
        const borrow = await lockBorrow(tx, id);
        if (!borrow) throw userError("Borrow request not found");
        if (borrow.status !== "PENDING_APPROVAL") throw userError("Borrow is not pending approval");
        const borrower = await tx.user.findUnique({ where: { id: borrow.userId }, select: { inactiveAt: true } });
        if (borrower?.inactiveAt) throw userError("This member's account is inactive. Reactivate it, or decline the request.");

        const updated = await tx.borrow.update({
          where: { id },
          data: { status: "BORROWED" },
          include: { user: true, book: true },
        });

        await createNotification(tx, {
          userId: borrow.userId,
          type: "BORROW_APPROVED",
          title: "Borrow Request Approved",
          message: `Your request to borrow "${borrow.book.title}" has been approved. Due date: ${borrow.dueDate.toLocaleDateString()}.`,
          link: "/dashboard",
          data: { borrowId: borrow.id, bookTitle: borrow.book.title },
        });
        return updated;
      });
    },

    rejectBorrow: async (_: unknown, { id, reason }: { id: string; reason?: string | null }, ctx: Ctx) => {
      requireStaff(ctx);
      await ctx.prisma.$transaction(async (tx) => {
        const borrow = await lockBorrow(tx, id);
        if (!borrow) throw userError("Borrow request not found");
        if (borrow.status !== "PENDING_APPROVAL") throw userError("Borrow is not pending approval");

        await tx.book.update({ where: { id: borrow.bookId }, data: { available: { increment: 1 } } });
        await tx.borrow.delete({ where: { id } });
        await createNotification(tx, {
          userId: borrow.userId,
          type: "BORROW_REJECTED",
          title: "Borrow Request Not Approved",
          message: `Your request to borrow "${borrow.book.title}" was not approved.${reason ? ` Reason: ${reason}` : ""}`,
          link: "/dashboard",
          data: { bookTitle: borrow.book.title },
        });
      });
      return true;
    },

    cancelBorrowRequest: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      const { userId } = requireUser(ctx);
      await ctx.prisma.$transaction(async (tx) => {
        const borrow = await lockBorrow(tx, id);
        if (!borrow) throw userError("Borrow request not found");
        if (borrow.status !== "PENDING_APPROVAL") throw userError("Can only cancel pending requests");
        if (borrow.userId !== userId) throw forbidden();

        await tx.book.update({ where: { id: borrow.bookId }, data: { available: { increment: 1 } } });
        await tx.borrow.delete({ where: { id } });
      });
      return true;
    },

    returnBook: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireUser(ctx);
      const returnedAt = new Date();

      return ctx.prisma.$transaction(async (tx) => {
        const borrow = await lockBorrow(tx, id);
        if (!borrow) throw userError("Borrow record not found");
        if (borrow.status === "RETURNED") throw userError("Book is already returned");
        if (borrow.status === "PENDING_APPROVAL") {
          throw userError("Cannot return a book that is pending approval");
        }
        requireSelfOrStaff(ctx, borrow.userId);

        await tx.book.update({ where: { id: borrow.bookId }, data: { available: { increment: 1 } } });

        const updated = await tx.borrow.update({
          where: { id },
          data: { status: "RETURNED", returnedAt },
          include: { user: true, book: true },
        });

        const { currency, reservationHoldHours } = await getInstitution(tx);
        const fine = await recordLateFine(tx, borrow, returnedAt);
        if (fine) {
          await createNotification(tx, {
            userId: borrow.userId,
            type: "FINE_ISSUED",
            title: "Late Return Fine Issued",
            message: `A fine of ${formatMoney(fine.amount, currency)} has been recorded for the late return of "${borrow.book.title}".`,
            link: "/dashboard",
            data: { borrowId: borrow.id, bookTitle: borrow.book.title, amount: fine.amount },
          });
        }

        // The returned copy goes to the first person waiting for it.
        const next = await tx.reservation.findFirst({
          where: { bookId: borrow.bookId, status: "PENDING" },
          orderBy: { createdAt: "asc" },
        });
        if (next) {
          await tx.reservation.update({
            where: { id: next.id },
            data: {
              status: "FULFILLED",
              expiresAt: new Date(Date.now() + reservationHoldHours * 60 * 60 * 1000),
            },
          });
          await createNotification(tx, {
            userId: next.userId,
            type: "RESERVATION_READY",
            title: "Your Reserved Book is Available",
            message: `"${borrow.book.title}" is now available for pickup. Please collect it within ${reservationHoldHours} hours.`,
            link: "/dashboard",
            data: { reservationId: next.id, bookTitle: borrow.book.title },
          });
        }
        return updated;
      });
    },
  },

  Borrow: {
    user: (parent: BorrowParent, _: unknown, ctx: Ctx) =>
      parent.user ?? ctx.prisma.user.findUnique({ where: { id: parent.userId } }),

    book: (parent: BorrowParent, _: unknown, ctx: Ctx) =>
      parent.book ?? ctx.prisma.book.findUnique({ where: { id: parent.bookId } }),

    fine: (parent: BorrowParent, _: unknown, ctx: Ctx) =>
      parent.fine !== undefined ? parent.fine : ctx.prisma.fine.findUnique({ where: { borrowId: parent.id } }),
  },
};
