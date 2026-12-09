/**
 * Photos and a logo that earlier versions kept at fixed paths
 * (avatars/<user id>.jpg, branding/logo.png under STORAGE_ROOT) become stored
 * files at start-up, where they are: nothing is moved or re-encoded. Runs on
 * every start and finds nothing to do once done.
 */

import { readFile } from "node:fs/promises";
import type { FileKind } from "@prisma/client";
import type { Db } from "../../db.js";
import { getInstitution, updateInstitution } from "../institution.js";
import { localDriver } from "./drivers.js";
import { sha256 } from "./files.js";

async function adopt(db: Db, kind: FileKind, key: string, mime: string): Promise<string | null> {
  const existing = await db.storedFile.findUnique({ where: { driver_key: { driver: "LOCAL", key } } });
  if (existing) return existing.id;
  let bytes: Buffer;
  try {
    bytes = await readFile(localDriver.path(key));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  const file = await db.storedFile.create({
    data: { kind, driver: "LOCAL", key, mime, size: bytes.length, sha256: sha256(bytes) },
  });
  return file.id;
}

export async function adoptLegacyFiles(db: Db): Promise<void> {
  const users = await db.user.findMany({
    where: { profilePicture: { startsWith: "/files/avatars/" } },
    select: { id: true, photoFileId: true },
  });
  for (const user of users) {
    // A photo whose file is gone is simply no photo.
    const photoFileId = user.photoFileId ?? (await adopt(db, "PHOTO", `avatars/${user.id}.jpg`, "image/jpeg"));
    await db.user.update({ where: { id: user.id }, data: { photoFileId, profilePicture: null } });
  }

  let logo = false;
  if (!(await getInstitution(db)).logoFileId) {
    const id = await adopt(db, "LOGO", "branding/logo.png", "image/png");
    if (id) {
      await updateInstitution(db, { logoFile: { connect: { id } } });
      logo = true;
    }
  }

  if (users.length || logo) {
    console.log(`[storage] adopted ${users.length} photo(s)${logo ? " and the logo" : ""} stored by an earlier version`);
  }
}
