import type { Author, Book, Category, Prisma } from "@prisma/client";
import { type Ctx, type Page, page, requireAdmin, requireStaff, userError } from "../context.js";
import { coverChange, coverUrl } from "../../services/covers.js";
import { deleteFile } from "../../services/storage/files.js";
import { copySoon } from "../../services/storage/remote.js";

interface BookCreateInput {
  title: string;
  isbn: string;
  description?: string | null;
  publishedAt: string;
  coverImage?: string | null;
  pageCount: number;
  quantity: number;
  authorIds?: string[] | null;
  categoryIds?: string[] | null;
}

type BookUpdateInput = Partial<BookCreateInput> & { available?: number | null };

/** A book row, possibly with its relations already loaded. */
type BookParent = Book & { authors?: Author[]; categories?: Category[] };

const withRelations = { authors: true, categories: true } as const;

function parseDate(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw userError("Invalid date format for publishedAt");
  return date;
}

function titleSearch(searchTitle: string | null | undefined): Prisma.BookWhereInput {
  return {
    deletedAt: null,
    ...(searchTitle && { title: { contains: searchTitle, mode: "insensitive" } }),
  };
}

export const bookResolvers = {
  Query: {
    book: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      const book = await ctx.prisma.book.findUnique({ where: { id }, include: withRelations });
      return book?.deletedAt ? null : book;
    },

    bookByIsbn: async (_: unknown, { isbn }: { isbn: string }, ctx: Ctx) => {
      const book = await ctx.prisma.book.findUnique({ where: { isbn } });
      return book?.deletedAt ? null : book;
    },

    books: (_: unknown, args: Page & { searchTitle?: string | null }, ctx: Ctx) =>
      ctx.prisma.book.findMany({
        where: titleSearch(args.searchTitle),
        ...page(args, 10),
        orderBy: { title: "asc" },
        include: withRelations,
      }),

    booksCount: (_: unknown, { searchTitle }: { searchTitle?: string | null }, ctx: Ctx) =>
      ctx.prisma.book.count({ where: titleSearch(searchTitle) }),

    booksByAuthor: (_: unknown, args: Page & { authorId: string }, ctx: Ctx) =>
      ctx.prisma.book.findMany({
        where: { deletedAt: null, authors: { some: { id: args.authorId } } },
        ...page(args, 10),
        orderBy: { title: "asc" },
        include: withRelations,
      }),

    booksByCategory: (_: unknown, args: Page & { categoryId: string }, ctx: Ctx) =>
      ctx.prisma.book.findMany({
        where: { deletedAt: null, categories: { some: { id: args.categoryId } } },
        ...page(args, 10),
        orderBy: { title: "asc" },
        include: withRelations,
      }),

    deletedBooks: (_: unknown, args: Page, ctx: Ctx) => {
      requireAdmin(ctx);
      return ctx.prisma.book.findMany({
        where: { deletedAt: { not: null } },
        ...page(args, 50),
        orderBy: { deletedAt: "desc" },
        include: withRelations,
      });
    },
  },

  Mutation: {
    createBook: async (_: unknown, { input }: { input: BookCreateInput }, ctx: Ctx) => {
      requireStaff(ctx, "Only librarians and admins can create books");
      if (!input.pageCount || input.pageCount < 1) throw userError("pageCount must be at least 1");
      if (!input.quantity || input.quantity < 1) throw userError("quantity must be at least 1");

      const existing = await ctx.prisma.book.findUnique({ where: { isbn: input.isbn } });
      if (existing) throw userError("Book with this ISBN already exists");
      const cover = coverChange(null, input.coverImage);

      const created = await ctx.prisma.book.create({
        data: {
          title: input.title,
          isbn: input.isbn,
          description: input.description ?? null,
          publishedAt: parseDate(input.publishedAt),
          coverImage: cover?.coverImage ?? null,
          pageCount: input.pageCount,
          quantity: input.quantity,
          available: input.quantity,
          authors: { connect: (input.authorIds ?? []).map((id) => ({ id })) },
          categories: { connect: (input.categoryIds ?? []).map((id) => ({ id })) },
        },
        include: withRelations,
      });
      if (created.coverImage) copySoon(ctx.prisma);
      return created;
    },

    updateBook: async (_: unknown, { id, input }: { id: string; input: BookUpdateInput }, ctx: Ctx) => {
      requireStaff(ctx, "Only librarians and admins can update books");

      const book = await ctx.prisma.book.findUnique({ where: { id } });
      if (!book || book.deletedAt) throw userError("Book not found");

      const data: Prisma.BookUpdateInput = {};
      if (input.title != null) data.title = input.title;
      if (input.isbn != null) data.isbn = input.isbn;
      if (input.description !== undefined) data.description = input.description;
      if (input.publishedAt != null) data.publishedAt = parseDate(input.publishedAt);
      const cover = coverChange(book, input.coverImage);
      if (cover) {
        data.coverImage = cover.coverImage;
        data.coverFile = { disconnect: true };
      }
      if (input.pageCount != null) {
        if (input.pageCount < 1) throw userError("pageCount must be at least 1");
        data.pageCount = input.pageCount;
      }
      if (input.quantity != null) {
        if (input.quantity < 1) throw userError("quantity must be at least 1");
        data.quantity = input.quantity;
      }
      if (input.available != null) data.available = input.available;
      if (input.authorIds?.length) {
        data.authors = { set: [], connect: input.authorIds.map((authorId) => ({ id: authorId })) };
      }
      if (input.categoryIds?.length) {
        data.categories = { set: [], connect: input.categoryIds.map((categoryId) => ({ id: categoryId })) };
      }

      const updated = await ctx.prisma.book.update({ where: { id }, data, include: withRelations });
      if (cover) {
        await deleteFile(ctx.prisma, book.coverFileId);
        if (cover.coverImage) copySoon(ctx.prisma);
      }
      return updated;
    },

    deleteBook: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireStaff(ctx, "Only librarians and admins can delete books");
      const book = await ctx.prisma.book.findUnique({ where: { id } });
      if (!book || book.deletedAt) throw userError("Book not found");

      const active = await ctx.prisma.borrow.count({ where: { bookId: id, status: "BORROWED" } });
      if (active > 0) throw userError("Cannot delete book because it is currently borrowed");

      return ctx.prisma.book.update({
        where: { id },
        data: { deletedAt: new Date() },
        include: withRelations,
      });
    },

    restoreBook: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireAdmin(ctx, "Only admins can restore books");
      const book = await ctx.prisma.book.findUnique({ where: { id } });
      if (!book) throw userError("Book not found");
      if (!book.deletedAt) throw userError("Book is not deleted");
      return ctx.prisma.book.update({ where: { id }, data: { deletedAt: null }, include: withRelations });
    },

    hardDeleteBook: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireAdmin(ctx, "Only admins can permanently delete books");
      const book = await ctx.prisma.book.findUnique({ where: { id } });
      if (!book) throw userError("Book not found");

      const active = await ctx.prisma.borrow.count({ where: { bookId: id, status: "BORROWED" } });
      if (active > 0) throw userError("Cannot permanently delete a book with active borrows");

      const deleted = await ctx.prisma.$transaction(async (tx) => {
        await tx.reservation.deleteMany({ where: { bookId: id } });
        await tx.review.deleteMany({ where: { bookId: id } });
        await tx.borrow.deleteMany({ where: { bookId: id } });
        return tx.book.delete({ where: { id } });
      });
      await deleteFile(ctx.prisma, book.coverFileId);
      return deleted;
    },
  },

  Book: {
    coverImage: (parent: Book) => coverUrl(parent),

    // Usually loaded eagerly above; these cover queries that did not include them.
    authors: (parent: BookParent, _: unknown, ctx: Ctx) =>
      parent.authors ?? ctx.prisma.author.findMany({ where: { books: { some: { id: parent.id } } } }),

    categories: (parent: BookParent, _: unknown, ctx: Ctx) =>
      parent.categories ??
      ctx.prisma.category.findMany({ where: { books: { some: { id: parent.id } } } }),

    borrows: (parent: Book, _: unknown, ctx: Ctx) =>
      ctx.prisma.borrow.findMany({ where: { bookId: parent.id } }),

    reviews: (parent: Book, _: unknown, ctx: Ctx) =>
      ctx.prisma.review.findMany({ where: { bookId: parent.id } }),
  },
};
