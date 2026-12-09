/**
 * Uploaded images, checked before anything is stored. Each kind (photo,
 * cover, logo) is then re-encoded by its own module, so nothing uploaded is
 * ever served as-is.
 */

import sharp from "sharp";
import { userError } from "../graphql/context.js";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Decoding stops past this many pixels, so a crafted file cannot exhaust memory. */
export const MAX_PIXELS = 50_000_000;

/** The bytes of an image sent as a data URL, or as bare base64. */
export function bytesFromDataUrl(data: string): Buffer {
  const match = /^data:[^;,]+;base64,(.*)$/s.exec(data.trim());
  return Buffer.from(match?.[1] ?? data, "base64");
}

/**
 * Checks that the bytes are an image in one of `formats` (sharp's names:
 * png, jpeg, webp, gif, svg) and returns its format. `what` names it in
 * messages ("logo", "photo").
 */
export async function checkImage(
  bytes: Buffer,
  what: string,
  formats: readonly string[],
  wrongFormat: string,
): Promise<string> {
  if (bytes.length === 0) throw userError(`The ${what} file is empty`);
  if (bytes.length > MAX_IMAGE_BYTES) throw userError(`The ${what} must be 5 MB or smaller`);

  let format: string | undefined;
  try {
    format = (await sharp(bytes, { limitInputPixels: MAX_PIXELS }).metadata()).format;
  } catch {
    throw userError("That file is not an image");
  }
  if (!format || !formats.includes(format)) throw userError(wrongFormat);
  return format;
}
