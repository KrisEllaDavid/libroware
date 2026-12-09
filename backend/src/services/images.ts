/** Uploaded images (sent as data URLs), checked before anything is stored. */

import { rename, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { userError } from "../graphql/context.js";

const MAX_BYTES = 5 * 1024 * 1024;
/** Decoding stops past this many pixels, so a crafted file cannot exhaust memory. */
export const MAX_PIXELS = 50_000_000;

/**
 * The bytes and format of an uploaded image. `what` names it in messages
 * ("logo", "photo"); `formats` are sharp's names (png, jpeg, webp, gif, svg).
 */
export async function readImage(
  data: string,
  what: string,
  formats: readonly string[],
  wrongFormat: string,
): Promise<{ bytes: Buffer; format: string }> {
  const match = /^data:[^;,]+;base64,(.*)$/s.exec(data.trim());
  const bytes = Buffer.from(match?.[1] ?? data, "base64");
  if (bytes.length === 0) throw userError(`The ${what} file is empty`);
  if (bytes.length > MAX_BYTES) throw userError(`The ${what} must be 5 MB or smaller`);

  let format: string | undefined;
  try {
    format = (await sharp(bytes, { limitInputPixels: MAX_PIXELS }).metadata()).format;
  } catch {
    throw userError("That file is not an image");
  }
  if (!format || !formats.includes(format)) throw userError(wrongFormat);
  return { bytes, format };
}

/** Written beside the old file, then swapped in, so a failure never leaves half a file. */
export async function replaceFile(target: string, contents: Buffer): Promise<void> {
  await writeFile(`${target}.new`, contents);
  await rename(`${target}.new`, target);
}
