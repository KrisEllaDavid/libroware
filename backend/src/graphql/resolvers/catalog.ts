/** Authors and categories: the two lookup lists books are filed under. */

import type { Author, Category } from "@prisma/client";
import { type Ctx, type Page, page, requireStaff, userError } from "../context.js";

const withRelations = { authors: true, categories: true } as const;

export const authorResolvers = {
  Query: {
    author: (_: unknown, { id }: { id: string }, ctx: Ctx) =>
      ctx.prisma.author.findUnique({ where: { id } }),

    authors: (_: unknown, args: Page & { searchName?: string | null }, ctx: Ctx) =>
      ctx.prisma.author.findMany({
        where: args.searchName ? { name: { contains: args.searchName, mode: "insensitive" } } : {},
        ...page(args, 10),
        orderBy: { name: "asc" },
      }),
  },

  Mutation: {
    createAuthor: (_: unknown, { input }: { input: { name: string } }, ctx: Ctx) => {
      requireStaff(ctx, "Only librarians and admins can create authors");
      const name = input.name?.trim();
      if (!name) throw userError("Author name is required");
      return ctx.prisma.author.create({ data: { name } });
    },

    updateAuthor: async (_: unknown, { id, input }: { id: string; input: { name?: string | null } }, ctx: Ctx) => {
      requireStaff(ctx, "Only librarians and admins can update authors");
      const author = await ctx.prisma.author.findUnique({ where: { id } });
      if (!author) throw userError("Author not found");
      const name = input.name?.trim();
      return ctx.prisma.author.update({ where: { id }, data: name ? { name } : {} });
    },

    deleteAuthor: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireStaff(ctx, "Only librarians and admins can delete authors");
      const author = await ctx.prisma.author.findUnique({ where: { id } });
      if (!author) throw userError("Author not found");
      const books = await ctx.prisma.book.count({ where: { authors: { some: { id } } } });
      if (books > 0) throw userError("Cannot delete author because they have associated books");
      return ctx.prisma.author.delete({ where: { id } });
    },
  },

  Author: {
    books: (parent: Author, _: unknown, ctx: Ctx) =>
      ctx.prisma.book.findMany({
        where: { authors: { some: { id: parent.id } } },
        include: withRelations,
      }),
  },
};

interface CategoryInput {
  name?: string | null;
  description?: string | null;
}

export const categoryResolvers = {
  Query: {
    category: (_: unknown, { id }: { id: string }, ctx: Ctx) =>
      ctx.prisma.category.findUnique({ where: { id } }),

    categories: (_: unknown, args: Page, ctx: Ctx) =>
      ctx.prisma.category.findMany({ ...page(args, 10), orderBy: { name: "asc" } }),
  },

  Mutation: {
    createCategory: async (_: unknown, { input }: { input: CategoryInput & { name: string } }, ctx: Ctx) => {
      requireStaff(ctx, "Only librarians and admins can create categories");
      const existing = await ctx.prisma.category.findUnique({ where: { name: input.name } });
      if (existing) throw userError("Category with this name already exists");
      return ctx.prisma.category.create({
        data: { name: input.name, description: input.description ?? null },
      });
    },

    updateCategory: async (_: unknown, { id, input }: { id: string; input: CategoryInput }, ctx: Ctx) => {
      requireStaff(ctx, "Only librarians and admins can update categories");
      const category = await ctx.prisma.category.findUnique({ where: { id } });
      if (!category) throw userError("Category not found");

      if (input.name && input.name !== category.name) {
        const taken = await ctx.prisma.category.findUnique({ where: { name: input.name } });
        if (taken) throw userError("Category with this name already exists");
      }
      return ctx.prisma.category.update({
        where: { id },
        data: {
          ...(input.name ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
        },
      });
    },

    deleteCategory: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireStaff(ctx, "Only librarians and admins can delete categories");
      const category = await ctx.prisma.category.findUnique({ where: { id } });
      if (!category) throw userError("Category not found");
      const books = await ctx.prisma.book.count({ where: { categories: { some: { id } } } });
      if (books > 0) throw userError("Cannot delete category because it has associated books");
      return ctx.prisma.category.delete({ where: { id } });
    },
  },

  Category: {
    books: (parent: Category, _: unknown, ctx: Ctx) =>
      ctx.prisma.book.findMany({
        where: { categories: { some: { id: parent.id } } },
        include: withRelations,
      }),
  },
};
