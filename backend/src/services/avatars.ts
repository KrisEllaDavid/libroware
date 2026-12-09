/**
 * Profile photos, kept on this server: STORAGE_ROOT/avatars/<user id>.jpg,
 * served at /files/avatars/. A photo is cropped square around its subject,
 * 400 px, and re-encoded as JPEG, so nothing uploaded is served as-is.
 *
 * Photos uploaded before this (Cloudinary URLs) keep working: the column
 * holds a URL either way.
 */

import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { config } from "../config.js";
import { MAX_PIXELS, readImage, replaceFile } from "./images.js";

export const AVATAR_DIR = path.join(config.storageRoot, "avatars");
export const AVATAR_URL = "/files/avatars";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fileFor(userId: string): string {
  // Ids come from the database, but a path is built from this one: be sure.
  if (!UUID.test(userId)) throw new Error(`Not a user id: ${userId}`);
  return path.join(AVATAR_DIR, `${userId}.jpg`);
}

/** Stores a photo for the user, replacing any before. Returns its URL. */
export async function saveAvatar(userId: string, data: string): Promise<string> {
  const { bytes } = await readImage(data, "photo", ["png", "jpeg", "webp", "gif"], "Use a JPEG, PNG or WebP photo");
  const photo = await sharp(bytes, { limitInputPixels: MAX_PIXELS, animated: false })
    .rotate()
    .resize(400, 400, { fit: "cover", position: sharp.strategy.attention })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();

  await mkdir(AVATAR_DIR, { recursive: true });
  await replaceFile(fileFor(userId), photo);
  // Versioned, so browsers fetch the new photo at once.
  return `${AVATAR_URL}/${userId}.jpg?v=${Date.now()}`;
}

export async function deleteAvatar(userId: string): Promise<void> {
  await rm(fileFor(userId), { force: true });
}

export const isStoredAvatar = (url: string | null | undefined) => !!url && url.startsWith(`${AVATAR_URL}/`);
