/**
 * Member photos. A photo is cropped square around its subject, 400 px, and
 * re-encoded as JPEG, then kept as a stored file (kind PHOTO).
 *
 * A photo still at an outside address (Cloudinary, before photos were stored
 * here) stays in `profilePicture` until the server copies it in
 * (storage/remote.ts).
 */

import type { User } from "@prisma/client";
import sharp from "sharp";
import type { Db } from "../db.js";
import { checkImage, MAX_PIXELS } from "./images.js";
import { attachFile, fileUrl, saveFile } from "./storage/files.js";

export async function photoJpeg(bytes: Buffer): Promise<Buffer> {
  await checkImage(bytes, "photo", ["png", "jpeg", "webp", "gif"], "Use a JPEG, PNG or WebP photo");
  return sharp(bytes, { limitInputPixels: MAX_PIXELS, animated: false })
    .rotate()
    .resize(400, 400, { fit: "cover", position: sharp.strategy.attention })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
}

/** Stores a photo for the member, replacing any before. */
export async function setPhoto(db: Db, user: Pick<User, "id" | "photoFileId">, bytes: Buffer): Promise<User> {
  const file = await saveFile(db, "PHOTO", await photoJpeg(bytes), "image/jpeg");
  return attachFile(db, file, user.photoFileId, (photoFileId) =>
    db.user.update({ where: { id: user.id }, data: { photoFileId, profilePicture: null } }),
  );
}

/** The photo's address: the stored file, or an outside one not copied yet. */
export const photoUrl = (user: Pick<User, "photoFileId" | "profilePicture">): string | null =>
  user.photoFileId ? fileUrl(user.photoFileId) : (user.profilePicture ?? null);
