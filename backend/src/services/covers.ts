/**
 * Book covers: at most 800 × 1200 px, re-encoded as JPEG on white, then kept
 * as a stored file (kind COVER).
 *
 * A cover found by ISBN lookup arrives as an outside address. It is kept in
 * `coverImage` until the server copies it in (storage/remote.ts), so the
 * catalogue never depends on another host for long.
 */

import type { Book } from "@prisma/client";
import sharp from "sharp";
import type { Db } from "../db.js";
import { userError } from "../graphql/context.js";
import { checkImage, MAX_PIXELS } from "./images.js";
import { attachFile, fileUrl, saveFile } from "./storage/files.js";

export async function coverJpeg(bytes: Buffer): Promise<Buffer> {
  await checkImage(bytes, "cover", ["png", "jpeg", "webp", "gif"], "Use a JPEG, PNG or WebP image for the cover");
  return sharp(bytes, { limitInputPixels: MAX_PIXELS, animated: false })
    .rotate()
    .resize(800, 1200, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
}

/** Stores a cover for the book, replacing any before. */
export async function setCover(db: Db, book: Pick<Book, "id" | "coverFileId">, bytes: Buffer): Promise<Book> {
  const file = await saveFile(db, "COVER", await coverJpeg(bytes), "image/jpeg");
  return attachFile(db, file, book.coverFileId, (coverFileId) =>
    db.book.update({ where: { id: book.id }, data: { coverFileId, coverImage: null } }),
  );
}

/** The cover's address: the stored file, or an outside one not copied yet. */
export const coverUrl = (book: Pick<Book, "coverFileId" | "coverImage">): string | null =>
  book.coverFileId ? fileUrl(book.coverFileId) : (book.coverImage ?? null);

/** An http(s) address of an image elsewhere, as ISBN lookup finds them. */
export function isRemoteUrl(value: string): boolean {
  if (value.length > 2000 || !/^https?:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * What a cover field sent by the book form means. The form sends back the
 * address it was given, so the book's current address means "no change"; an
 * empty value removes the cover; an outside address replaces it, to be copied
 * in. Covers are uploaded separately (uploadFile), never set by address here.
 */
export function coverChange(
  book: Pick<Book, "coverFileId" | "coverImage"> | null,
  value: string | null | undefined,
): { coverImage: string | null } | null {
  if (value === undefined) return null;
  const next = value?.trim() || null;
  if (book && next === coverUrl(book)) return null;
  // A stored cover's address from a form opened before someone else uploaded a new one.
  if (book && next?.startsWith("/files/")) return null;
  if (next === null) return { coverImage: null };
  if (!isRemoteUrl(next)) throw userError("Upload the cover, or use one found by ISBN lookup");
  return { coverImage: next };
}
