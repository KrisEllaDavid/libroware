/**
 * E-books: opening a file to read, where each reader is in it, their
 * bookmarks, and the staff's edits to a book's files. Files are added through
 * POST /uploads/ebooks/<book id> (services/ebooks/upload.ts).
 */

import type { Book, EbookFile, Prisma, ReadingProgress, StoredFile, User } from "@prisma/client";
import { canStamp, refusal, signLink, stampedCopy } from "../../services/ebooks/access.js";
import { deleteFile } from "../../services/storage/files.js";
import { type Ctx, type Page, forbidden, isStaff, page, requireStaff, requireUser, userError } from "../context.js";

type Entry = EbookFile & { book?: Book; file?: StoredFile };

/** Books whose e-book members may open. */
const readableBook = { deletedAt: null, format: { not: "PHYSICAL" } } as const;

/**
 * Reading history's search: every word must match the title, the volume's
 * name, or the reader's name, email or matricule.
 */
function readingWhere(search: string | null | undefined): Prisma.ReadingProgressWhereInput {
  const words = search?.trim() ? search.trim().split(/\s+/).slice(0, 4) : [];
  const like = (word: string) => ({ contains: word, mode: "insensitive" as const });
  if (words.length === 0) return {};
  return {
    AND: words.map((word) => ({
      OR: [
        { ebookFile: { book: { title: like(word) } } },
        { ebookFile: { label: like(word) } },
        { user: { firstName: like(word) } },
        { user: { lastName: like(word) } },
        { user: { email: like(word) } },
        { user: { matricule: like(word) } },
      ],
    })),
  };
}
const MAX_BOOKMARKS = 200;

/** A file the signed-in person may read: staff see every file, members those of readable books. */
async function readableEntry(ctx: Ctx, id: string) {
  const viewer = requireUser(ctx);
  const entry = await ctx.prisma.ebookFile.findUnique({ where: { id }, include: { book: true, file: true } });
  if (!entry) return null;
  if (!isStaff(viewer.role) && (entry.book.deletedAt || entry.book.format === "PHYSICAL")) return null;
  return entry;
}

/** A place in an EPUB (EPUB 3 Canonical Fragment Identifier), e.g. "epubcfi(/6/4[ch01]!/4/2/1:0)". */
const CFI = /^epubcfi\(\/\d[^\u0000-\u001f]*\)$/;

/** A position in a PDF is a page number within the file; in an EPUB, a CFI. */
function checkPosition(entry: Entry, position: string): string {
  if (entry.format === "EPUB") {
    const cfi = position.trim();
    if (cfi.length > 1000 || !CFI.test(cfi)) throw userError("That place is not in this book");
    return cfi;
  }
  const page = Number(position);
  if (!Number.isInteger(page) || page < 1 || (entry.pageCount != null && page > entry.pageCount)) {
    throw userError("That page is not in this book");
  }
  return String(page);
}

export const ebookResolvers = {
  Query: {
    ebookFile: (_: unknown, { id }: { id: string }, ctx: Ctx) => readableEntry(ctx, id),

    readingHistory: (_: unknown, args: Page & { search?: string | null }, ctx: Ctx) => {
      requireStaff(ctx);
      return ctx.prisma.readingProgress.findMany({
        where: readingWhere(args.search),
        orderBy: [{ updatedAt: "desc" }, { userId: "asc" }, { ebookFileId: "asc" }],
        ...page(args, 25),
        include: { user: true, ebookFile: { include: { book: true } } },
      });
    },

    readingHistoryCount: (_: unknown, { search }: { search?: string | null }, ctx: Ctx) => {
      requireStaff(ctx);
      return ctx.prisma.readingProgress.count({ where: readingWhere(search) });
    },

    continueReading: (_: unknown, { take }: { take?: number | null }, ctx: Ctx) => {
      const { userId } = requireUser(ctx);
      return ctx.prisma.readingProgress.findMany({
        where: { userId, ebookFile: { book: readableBook } },
        orderBy: { updatedAt: "desc" },
        take: Math.min(Math.max(take ?? 6, 1), 20),
        include: { ebookFile: { include: { book: true } } },
      });
    },
  },

  Mutation: {
    openEbook: async (_: unknown, { id, download }: { id: string; download?: boolean | null }, ctx: Ctx) => {
      const viewer = requireUser(ctx);
      const entry = await ctx.prisma.ebookFile.findUnique({ where: { id }, include: { book: true, file: true } });
      if (!entry) throw userError("E-book not found");
      const user = await ctx.prisma.user.findUnique({ where: { id: viewer.userId } });
      const refused = refusal(entry.book, user, download === true);
      if (refused || !user) throw download ? forbidden(refused ?? undefined) : userError(refused ?? "Not allowed");
      // The reader's stamped copy is made now, so the first page does not wait for it.
      if (entry.book.watermark && canStamp(entry.file.mime)) await stampedCopy(ctx.prisma, entry.file, user);
      return signLink(user.id, entry.fileId, download === true);
    },

    saveReadingProgress: async (
      _: unknown,
      args: { ebookFileId: string; position: string; fraction: number },
      ctx: Ctx,
    ) => {
      const { userId } = requireUser(ctx);
      const entry = await readableEntry(ctx, args.ebookFileId);
      if (!entry) throw userError("E-book not found");
      const position = checkPosition(entry, args.position);
      const fraction = Number.isFinite(args.fraction) ? Math.min(Math.max(args.fraction, 0), 1) : 0;
      return ctx.prisma.readingProgress.upsert({
        where: { userId_ebookFileId: { userId, ebookFileId: entry.id } },
        create: { userId, ebookFileId: entry.id, position, fraction },
        update: { position, fraction },
      });
    },

    addBookmark: async (
      _: unknown,
      args: { ebookFileId: string; position: string; label: string },
      ctx: Ctx,
    ) => {
      const { userId } = requireUser(ctx);
      const entry = await readableEntry(ctx, args.ebookFileId);
      if (!entry) throw userError("E-book not found");
      const label = args.label.trim().slice(0, 120);
      if (!label) throw userError("Give the bookmark a name");
      const count = await ctx.prisma.bookmark.count({ where: { userId, ebookFileId: entry.id } });
      if (count >= MAX_BOOKMARKS) throw userError(`A book can hold ${MAX_BOOKMARKS} bookmarks`);
      return ctx.prisma.bookmark.create({
        data: { userId, ebookFileId: entry.id, position: checkPosition(entry, args.position), label },
      });
    },

    removeBookmark: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      const { userId } = requireUser(ctx);
      const { count } = await ctx.prisma.bookmark.deleteMany({ where: { id, userId } });
      return count > 0;
    },

    updateEbookFile: async (_: unknown, { id, label }: { id: string; label?: string | null }, ctx: Ctx) => {
      requireStaff(ctx, "Only library staff can change e-book files");
      const entry = await ctx.prisma.ebookFile.findUnique({ where: { id } });
      if (!entry) throw userError("E-book file not found");
      return ctx.prisma.ebookFile.update({ where: { id }, data: { label: label?.trim().slice(0, 120) || null } });
    },

    removeEbookFile: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireStaff(ctx, "Only library staff can remove e-book files");
      const entry = await ctx.prisma.ebookFile.findUnique({ where: { id } });
      if (!entry) throw userError("E-book file not found");
      // Deleting the stored file takes the entry, its readers' progress and
      // bookmarks, and their stamped copies with it.
      await ctx.prisma.ebookFile.delete({ where: { id } });
      await deleteFile(ctx.prisma, entry.fileId);
      return ctx.prisma.book.findUnique({ where: { id: entry.bookId } });
    },
  },

  Book: {
    ebooks: (parent: Book & { ebooks?: EbookFile[] }, _: unknown, ctx: Ctx) =>
      parent.ebooks ?? ctx.prisma.ebookFile.findMany({ where: { bookId: parent.id }, orderBy: { createdAt: "asc" } }),
  },

  EbookFile: {
    book: (parent: Entry, _: unknown, ctx: Ctx) =>
      parent.book ?? ctx.prisma.book.findUnique({ where: { id: parent.bookId } }),
    size: async (parent: Entry, _: unknown, ctx: Ctx) =>
      parent.file?.size ?? (await ctx.prisma.storedFile.findUnique({ where: { id: parent.fileId } }))?.size ?? 0,
    fileName: (parent: Entry, _: unknown, ctx: Ctx) => (isStaff(ctx.role) ? parent.fileName : null),
    myProgress: (parent: Entry, _: unknown, ctx: Ctx) =>
      ctx.userId
        ? ctx.prisma.readingProgress.findUnique({ where: { userId_ebookFileId: { userId: ctx.userId, ebookFileId: parent.id } } })
        : null,
    myBookmarks: (parent: Entry, _: unknown, ctx: Ctx) =>
      ctx.userId
        ? ctx.prisma.bookmark.findMany({ where: { userId: ctx.userId, ebookFileId: parent.id }, orderBy: { createdAt: "asc" } })
        : [],
  },

  ReadingProgress: {
    ebookFile: (parent: ReadingProgress & { ebookFile?: EbookFile }, _: unknown, ctx: Ctx) =>
      parent.ebookFile ?? ctx.prisma.ebookFile.findUnique({ where: { id: parent.ebookFileId } }),
    // Progress reaches only its reader and staff, so the reader may be shown.
    user: (parent: ReadingProgress & { user?: User }, _: unknown, ctx: Ctx) =>
      parent.user ?? ctx.prisma.user.findUnique({ where: { id: parent.userId } }),
  },
};
