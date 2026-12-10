import type { Book, Review } from "@prisma/client";
import { type Ctx, type Page, forbidden, isStaff, page, requireUser, userError } from "../context.js";

const MAX_COMMENT = 2000;

interface ReviewInput {
  rating?: number | null;
  comment?: string | null;
}

function validate(input: ReviewInput): void {
  if (input.rating != null && (input.rating < 1 || input.rating > 5)) {
    throw userError("Rating must be between 1 and 5");
  }
  if (input.comment && input.comment.length > MAX_COMMENT) {
    throw userError(`Comment must be ${MAX_COMMENT} characters or fewer`);
  }
}

export const reviewResolvers = {
  Query: {
    review: (_: unknown, { id }: { id: string }, ctx: Ctx) =>
      ctx.prisma.review.findUnique({ where: { id }, include: { book: true } }),

    bookReviews: (_: unknown, args: Page & { bookId: string }, ctx: Ctx) =>
      ctx.prisma.review.findMany({
        where: { bookId: args.bookId },
        ...page(args, 10),
        orderBy: { createdAt: "desc" },
        include: { book: true },
      }),
  },

  Mutation: {
    createReview: async (_: unknown, { input }: { input: ReviewInput & { bookId: string; rating: number } }, ctx: Ctx) => {
      const { userId } = requireUser(ctx);
      validate(input);

      const book = await ctx.prisma.book.findUnique({ where: { id: input.bookId } });
      if (!book) throw userError("Book not found");
      const user = await ctx.prisma.user.findUnique({ where: { id: userId } });
      if (!user) throw userError("User not found");

      const existing = await ctx.prisma.review.findFirst({ where: { bookId: input.bookId, userId } });
      if (existing) throw userError("You have already reviewed this book");

      return ctx.prisma.review.create({
        data: {
          book: { connect: { id: input.bookId } },
          user: { connect: { id: userId } },
          userEmail: user.email ?? "",
          userName: `${user.firstName} ${user.lastName}`,
          rating: input.rating,
          comment: input.comment ?? null,
        },
        include: { book: true },
      });
    },

    updateReview: async (_: unknown, { id, input }: { id: string; input: ReviewInput }, ctx: Ctx) => {
      const viewer = requireUser(ctx);
      const review = await ctx.prisma.review.findUnique({ where: { id } });
      if (!review) throw userError("Review not found");
      if (review.userId !== viewer.userId && viewer.role !== "ADMIN") throw forbidden();
      validate(input);

      return ctx.prisma.review.update({
        where: { id },
        data: {
          ...(input.rating != null && { rating: input.rating }),
          ...(input.comment !== undefined && { comment: input.comment }),
        },
        include: { book: true },
      });
    },

    deleteReview: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      const viewer = requireUser(ctx);
      const review = await ctx.prisma.review.findUnique({ where: { id } });
      if (!review) throw userError("Review not found");
      if (review.userId !== viewer.userId && viewer.role !== "ADMIN") throw forbidden();
      return ctx.prisma.review.delete({ where: { id }, include: { book: true } });
    },
  },

  Review: {
    book: (parent: Review & { book?: Book }, _: unknown, ctx: Ctx) =>
      parent.book ?? ctx.prisma.book.findUnique({ where: { id: parent.bookId } }),

    // Reviews are public, their authors' email addresses are not: only the
    // author (who needs it to find their own review) and staff see it.
    userEmail: (parent: Review, _: unknown, ctx: Ctx) =>
      parent.userId === ctx.userId || isStaff(ctx.role) ? parent.userEmail : "",

    // How the author finds their own review: by account, as they may have no email.
    mine: (parent: Review, _: unknown, ctx: Ctx) => !!ctx.userId && parent.userId === ctx.userId,
  },
};
