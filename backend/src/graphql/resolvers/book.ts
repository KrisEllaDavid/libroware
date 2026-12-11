import type { Author, Book, BookFormat, Category, EbookAccess, Prisma } from "@prisma/client";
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
  /** Unknown for some books. */
  pageCount?: number | null;
  /** Ignored for an e-book only, which has no copies. */
  quantity: number;
  format?: BookFormat | null;
  ebookAccess?: EbookAccess | null;
  watermark?: boolean | null;
  authorIds?: string[] | null;
  categoryIds?: string[] | null;
}

type BookUpdateInput = Partial<BookCreateInput> & { available?: number | null };

/** A book row, possibly with its relations already loaded. */
type BookParent = Book & { authors?: Author[]; categories?: Category[] };

const withRelations = {
  authors: true,
  categories: true,
  ebooks: { orderBy: { createdAt: "asc" } },
} as const;

/** A page count, when one is given: a whole number of pages. */
function pageCountOf(value: number | null | undefined): number | null {
  if (value == null) return null;
  if (!Number.isInteger(value) || value < 1) throw userError("pageCount must be at least 1");
  return value;
}

/** Requests waiting, and copies out or overdue: they hold a copy. */
const HOLDING = ["PENDING_APPROVAL", "BORROWED", "OVERDUE"] as const;

/**
 * Copies, and how many are on the shelf, after the format or the number of
 * copies changes. Copies out stay out: adding a copy puts one more on the
 * shelf, and the library cannot hold fewer copies than are on loan.
 */
async function copies(
  ctx: Ctx,
  book: Book,
  format: BookFormat,
  quantity: number | null | undefined,
): Promise<{ quantity: number; available: number } | null> {
  if (format === "DIGITAL") {
    if (book.format === "DIGITAL") return null;
    const holding = await ctx.prisma.borrow.count({ where: { bookId: book.id, status: { in: [...HOLDING] } } });
    if (holding > 0) {
      throw userError("Copies of this book are on loan or requested. They must come back before it becomes an e-book only.");
    }
    return { quantity: 0, available: 0 };
  }
  const wanted = quantity ?? book.quantity;
  if (wanted === book.quantity && book.format !== "DIGITAL") return null;
  if (!Number.isInteger(wanted) || wanted < 1) throw userError("A printed book needs at least one copy");
  const out = book.quantity - book.available;
  if (wanted < out) throw userError(`${out} copies are on loan or requested: the library cannot hold fewer than that`);
  return { quantity: wanted, available: wanted - out };
}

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
      const pageCount = pageCountOf(input.pageCount);
      const format = input.format ?? "PHYSICAL";
      const quantity = format === "DIGITAL" ? 0 : input.quantity;
      if (format !== "DIGITAL" && (!quantity || quantity < 1)) throw userError("quantity must be at least 1");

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
          pageCount,
          format,
          quantity,
          available: quantity,
          ebookAccess: input.ebookAccess ?? "ONLINE",
          watermark: input.watermark ?? true,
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
      // Null clears it: the page count is not known.
      if (input.pageCount !== undefined) data.pageCount = pageCountOf(input.pageCount);
      const format = input.format ?? book.format;
      if (format === "PHYSICAL" && book.format !== "PHYSICAL") {
        if (await ctx.prisma.ebookFile.count({ where: { bookId: id } })) {
          throw userError("Remove the e-book files before making this a printed book only");
        }
      }
      data.format = format;
      const counts = await copies(ctx, book, format, input.quantity);
      if (counts) Object.assign(data, counts);
      if (input.available != null && format !== "DIGITAL") {
        const quantity = counts?.quantity ?? book.quantity;
        if (input.available < 0 || input.available > quantity) throw userError("available must be between 0 and the number of copies");
        data.available = input.available;
      }
      if (input.ebookAccess != null) data.ebookAccess = input.ebookAccess;
      if (input.watermark != null) data.watermark = input.watermark;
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
      const ebooks = await ctx.prisma.ebookFile.findMany({ where: { bookId: id }, select: { fileId: true } });

      const deleted = await ctx.prisma.$transaction(async (tx) => {
        await tx.reservation.deleteMany({ where: { bookId: id } });
        await tx.review.deleteMany({ where: { bookId: id } });
        await tx.borrow.deleteMany({ where: { bookId: id } });
        return tx.book.delete({ where: { id } });
      });
      await deleteFile(ctx.prisma, book.coverFileId);
      for (const { fileId } of ebooks) await deleteFile(ctx.prisma, fileId);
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
