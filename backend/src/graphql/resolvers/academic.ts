import type { AcademicLevel, AcademicUnit, User } from "@prisma/client";
import type { DbTx } from "../../db.js";
import {
  type StructureInput,
  forgetStructure,
  getStructure,
  saveStructure,
  unitPath,
} from "../../services/academicStructure.js";
import { type Ctx, isStaff, requireAdmin, requireStaff } from "../context.js";

type Counted<T> = T & { memberCount?: number };

/** The structure, each unit and level with how many members it has. */
async function structureWithCounts(prisma: DbTx) {
  const structure = await getStructure(prisma);
  const [byUnit, byLevel] = await Promise.all([
    prisma.user.groupBy({ by: ["unitId"], where: { deletedAt: null, unitId: { not: null } }, _count: { _all: true } }),
    prisma.user.groupBy({ by: ["levelId"], where: { deletedAt: null, levelId: { not: null } }, _count: { _all: true } }),
  ]);
  const units = new Map(byUnit.map((row) => [row.unitId, row._count._all]));
  const levels = new Map(byLevel.map((row) => [row.levelId, row._count._all]));
  return {
    units: structure.units.map((u) => ({ ...u, memberCount: units.get(u.id) ?? 0 })),
    levels: structure.levels.map((l) => ({ ...l, memberCount: levels.get(l.id) ?? 0 })),
  };
}

/** A person's place in the structure is part of their record: theirs and the library's to see. */
const seesRecord = (ctx: Ctx, person: User) => ctx.userId === person.id || isStaff(ctx.role);

export const academicResolvers = {
  Query: {
    academicStructure: (_: unknown, __: unknown, ctx: Ctx) => {
      requireStaff(ctx);
      return structureWithCounts(ctx.prisma);
    },
  },

  Mutation: {
    saveAcademicStructure: async (_: unknown, { input }: { input: StructureInput }, ctx: Ctx) => {
      requireAdmin(ctx);
      try {
        await ctx.prisma.$transaction((tx) => saveStructure(tx, input), { timeout: 30_000 });
      } finally {
        forgetStructure();
      }
      return structureWithCounts(ctx.prisma);
    },
  },

  AcademicUnit: {
    path: async (unit: AcademicUnit, _: unknown, ctx: Ctx) => unitPath(await getStructure(ctx.prisma), unit.id),
    memberCount: (unit: Counted<AcademicUnit>, _: unknown, ctx: Ctx) =>
      unit.memberCount ?? ctx.prisma.user.count({ where: { unitId: unit.id, deletedAt: null } }),
  },

  AcademicLevel: {
    memberCount: (level: Counted<AcademicLevel>, _: unknown, ctx: Ctx) =>
      level.memberCount ?? ctx.prisma.user.count({ where: { levelId: level.id, deletedAt: null } }),
  },

  User: {
    unit: async (person: User, _: unknown, ctx: Ctx) =>
      person.unitId && seesRecord(ctx, person)
        ? ((await getStructure(ctx.prisma)).unitsById.get(person.unitId) ?? null)
        : null,
    academicLevel: async (person: User, _: unknown, ctx: Ctx) =>
      person.levelId && seesRecord(ctx, person)
        ? ((await getStructure(ctx.prisma)).levelsById.get(person.levelId) ?? null)
        : null,
  },
};
