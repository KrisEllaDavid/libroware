/**
 * Stored files: book covers, member photos and the institution's logo.
 *
 * Each file is one StoredFile row (which driver holds it, under which key,
 * its type, size and SHA-256) and is served at /files/<id> (./serve.ts). A
 * new upload is a new row with a new id, never an overwrite, so a file's
 * address can be cached for good and the bytes behind it never change.
 *
 * Bytes are written before the row, and removed after it: a failure can
 * leave stray bytes (logged), never a row pointing at nothing.
 */

import { createHash, randomUUID } from "node:crypto";
import type { FileKind, StoredFile } from "@prisma/client";
import type { Db } from "../../db.js";
import { getInstitution } from "../institution.js";
import { availableDrivers, driverFor } from "./drivers.js";

const FOLDERS: Record<FileKind, string> = { COVER: "covers", PHOTO: "photos", LOGO: "branding" };
const EXTENSIONS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** Where a stored file is served. */
export const fileUrl = (id: string) => `/files/${id}`;

export const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Stores the bytes through the institution's driver and records them. */
export async function saveFile(db: Db, kind: FileKind, bytes: Buffer, mime: string): Promise<StoredFile> {
  const { storageDriver } = await getInstitution(db);
  // Cloudinary chosen, then CLOUDINARY_URL removed: keep accepting uploads.
  const driver = driverFor(availableDrivers().includes(storageDriver) ? storageDriver : "LOCAL");
  const id = randomUUID();
  const key = `${FOLDERS[kind]}/${id}.${EXTENSIONS[mime] ?? "bin"}`;

  await driver.put(key, bytes, mime);
  try {
    return await db.storedFile.create({
      data: { id, kind, driver: driver.name, key, mime, size: bytes.length, sha256: sha256(bytes) },
    });
  } catch (err) {
    await removeBytes({ driver: driver.name, key });
    throw err;
  }
}

async function removeBytes(file: Pick<StoredFile, "driver" | "key">): Promise<void> {
  try {
    await driverFor(file.driver).delete(file.key);
  } catch (err) {
    console.warn(`[storage] could not remove ${file.driver} ${file.key}: ${(err as Error).message}`);
  }
}

/**
 * Deletes a file: the row (whatever pointed at it is cleared by its foreign
 * key), then the bytes. Call it outside transactions, after the change that
 * stopped using the file has committed.
 */
export async function deleteFile(db: Db, id: string | null | undefined): Promise<void> {
  if (!id) return;
  const file = await db.storedFile.delete({ where: { id } }).catch((err: unknown) => {
    // Already deleted (P2025): by a concurrent request, or the sweep.
    if ((err as { code?: string }).code === "P2025") return null;
    throw err;
  });
  if (file) await removeBytes(file);
}

/**
 * Points an owner (a book, a member, the institution) at a newly saved file,
 * then deletes the file it replaces. If pointing fails, the new file is
 * deleted instead and the error goes on.
 */
export async function attachFile<T>(
  db: Db,
  file: StoredFile,
  previousId: string | null,
  attach: (fileId: string) => Promise<T>,
): Promise<T> {
  let owner: T;
  try {
    owner = await attach(file.id);
  } catch (err) {
    await deleteFile(db, file.id);
    throw err;
  }
  if (previousId && previousId !== file.id) await deleteFile(db, previousId);
  return owner;
}

/**
 * Files nothing points at, left by two uploads racing for the same owner or a
 * process stopped between saving a file and attaching it. Removed once they
 * are a day old, which no upload in progress can be.
 */
export async function sweepOrphans(db: Db): Promise<number> {
  const orphans = await db.storedFile.findMany({
    where: {
      createdAt: { lt: new Date(Date.now() - 86_400_000) },
      bookCover: { is: null },
      userPhoto: { is: null },
      institutionLogo: { is: null },
    },
    select: { id: true },
    take: 200,
  });
  for (const { id } of orphans) await deleteFile(db, id);
  return orphans.length;
}
