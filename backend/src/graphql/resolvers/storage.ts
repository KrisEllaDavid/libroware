/** Storage settings (admins): where new files go, what is stored, and outside images. */

import type { StorageDriver } from "@prisma/client";
import { getInstitution, updateInstitution } from "../../services/institution.js";
import { availableDrivers } from "../../services/storage/drivers.js";
import { copyRemoteImages, countRemoteImages } from "../../services/storage/remote.js";
import { type Ctx, requireAdmin, userError } from "../context.js";

async function storageStatus(ctx: Ctx) {
  const [institution, usage, remoteImages] = await Promise.all([
    getInstitution(ctx.prisma),
    ctx.prisma.storedFile.groupBy({ by: ["driver"], _count: { _all: true }, _sum: { size: true } }),
    countRemoteImages(ctx.prisma),
  ]);
  return {
    driver: institution.storageDriver,
    available: availableDrivers(),
    usage: usage.map((row) => ({ driver: row.driver, files: row._count._all, bytes: row._sum.size ?? 0 })),
    remoteImages,
  };
}

export const storageResolvers = {
  Query: {
    storageStatus: (_: unknown, __: unknown, ctx: Ctx) => {
      requireAdmin(ctx);
      return storageStatus(ctx);
    },
  },

  Mutation: {
    setStorageDriver: async (_: unknown, { driver }: { driver: StorageDriver }, ctx: Ctx) => {
      requireAdmin(ctx);
      if (!availableDrivers().includes(driver)) {
        throw userError("Cloudinary is not configured on this server (CLOUDINARY_URL is not set)");
      }
      await updateInstitution(ctx.prisma, { storageDriver: driver });
      return storageStatus(ctx);
    },

    copyRemoteImages: (_: unknown, __: unknown, ctx: Ctx) => {
      requireAdmin(ctx);
      return copyRemoteImages(ctx.prisma, { retryNow: true });
    },
  },
};
