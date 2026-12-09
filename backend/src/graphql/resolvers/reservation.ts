import type { Book, Reservation, User } from "@prisma/client";
import {
  type Ctx,
  type Page,
  page,
  requireSelfOrStaff,
  requireStaff,
  requireUser,
  userError,
} from "../context.js";

const RESERVATION_EXPIRY_HOURS = 48;

type ReservationParent = Reservation & { user?: User; book?: Book };

export const reservationResolvers = {
  Query: {
    reservation: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireUser(ctx);
      const reservation = await ctx.prisma.reservation.findUnique({
        where: { id },
        include: { book: true, user: true },
      });
      if (reservation) requireSelfOrStaff(ctx, reservation.userId);
      return reservation;
    },

    userReservations: async (_: unknown, args: Page & { userId: string }, ctx: Ctx) => {
      requireSelfOrStaff(ctx, args.userId);
      await ctx.prisma.reservation.updateMany({
        where: { userId: args.userId, status: "PENDING", expiresAt: { lt: new Date() } },
        data: { status: "EXPIRED" },
      });
      return ctx.prisma.reservation.findMany({
        where: { userId: args.userId },
        ...page(args, 20),
        orderBy: { createdAt: "desc" },
        include: { book: { include: { authors: true } } },
      });
    },

    bookReservations: (_: unknown, args: Page & { bookId: string }, ctx: Ctx) => {
      requireStaff(ctx);
      return ctx.prisma.reservation.findMany({
        where: { bookId: args.bookId, status: "PENDING" },
        ...page(args, 20),
        orderBy: { createdAt: "asc" }, // first come, first served
        include: { user: true },
      });
    },
  },

  Mutation: {
    createReservation: async (_: unknown, { bookId }: { bookId: string }, ctx: Ctx) => {
      const { userId } = requireUser(ctx);
      const book = await ctx.prisma.book.findUnique({ where: { id: bookId } });
      if (!book || book.deletedAt) throw userError("Book not found");
      if (book.format === "DIGITAL") throw userError("This is an e-book: open it from the catalogue to read it");
      if (book.available > 0) throw userError("Book is currently available — borrow it directly");

      const existing = await ctx.prisma.reservation.findFirst({
        where: { bookId, userId, status: "PENDING" },
      });
      if (existing) throw userError("You already have an active reservation for this book");

      return ctx.prisma.reservation.create({
        data: {
          bookId,
          userId,
          expiresAt: new Date(Date.now() + RESERVATION_EXPIRY_HOURS * 60 * 60 * 1000),
        },
        include: { book: { include: { authors: true } }, user: true },
      });
    },

    cancelReservation: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireUser(ctx);
      const reservation = await ctx.prisma.reservation.findUnique({ where: { id } });
      if (!reservation) throw userError("Reservation not found");
      requireSelfOrStaff(ctx, reservation.userId);
      return ctx.prisma.reservation.update({
        where: { id },
        data: { status: "CANCELLED" },
        include: { book: true, user: true },
      });
    },
  },

  Reservation: {
    book: (parent: ReservationParent, _: unknown, ctx: Ctx) =>
      parent.book ??
      ctx.prisma.book.findUnique({ where: { id: parent.bookId }, include: { authors: true } }),
    user: (parent: ReservationParent, _: unknown, ctx: Ctx) =>
      parent.user ?? ctx.prisma.user.findUnique({ where: { id: parent.userId } }),
  },
};
