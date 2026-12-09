/**
 * The institution's logo, shown inside the app beside Libroware's own mark.
 * Libroware's name and icons never change; the institution adds its logo and
 * colours.
 *
 * An uploaded image (PNG, JPEG, WebP, GIF or SVG) is stored as one PNG,
 * trimmed and at most 512 px across (a stored file of kind LOGO). Nothing
 * uploaded is served as-is, so an SVG cannot carry script to the browser.
 */

import type { Institution } from "@prisma/client";
import sharp from "sharp";
import type { Db } from "../db.js";
import { checkImage, MAX_PIXELS } from "./images.js";
import { getInstitution, updateInstitution } from "./institution.js";
import { attachFile, deleteFile, fileUrl, saveFile } from "./storage/files.js";

export async function logoPng(bytes: Buffer): Promise<Buffer> {
  const format = await checkImage(
    bytes,
    "logo",
    ["png", "jpeg", "webp", "gif", "svg"],
    "Use a PNG, JPEG, WebP or SVG image for the logo",
  );

  // SVGs are drawn large enough to stay sharp at 512 px; uniform margins are trimmed.
  let logo = await sharp(bytes, {
    density: format === "svg" ? 300 : undefined,
    animated: false,
    limitInputPixels: MAX_PIXELS,
  })
    .rotate()
    .png()
    .toBuffer();
  try {
    logo = await sharp(logo).trim({ threshold: 10 }).toBuffer();
  } catch {
    // A single-colour image has nothing left after trimming: keep it whole.
  }
  return sharp(logo)
    .resize(512, 512, { fit: "inside", withoutEnlargement: format !== "svg" })
    .png()
    .toBuffer();
}

/** Stores an uploaded image as the logo, replacing any before. */
export async function setLogo(db: Db, bytes: Buffer): Promise<Institution> {
  const { logoFileId } = await getInstitution(db);
  const file = await saveFile(db, "LOGO", await logoPng(bytes), "image/png");
  return attachFile(db, file, logoFileId, (id) => updateInstitution(db, { logoFile: { connect: { id } } }));
}

export async function removeLogo(db: Db): Promise<Institution> {
  const { logoFileId } = await getInstitution(db);
  const institution = await updateInstitution(db, { logoFile: { disconnect: true } });
  await deleteFile(db, logoFileId);
  return institution;
}

export const logoUrl = (institution: Pick<Institution, "logoFileId">): string | null =>
  institution.logoFileId ? fileUrl(institution.logoFileId) : null;

/**
 * The web app manifest. The installed app is Libroware, with Libroware's
 * icons; only its theme colour and language follow the institution, so the
 * window and status bar match the colours inside.
 */
export function webManifest(institution: Institution) {
  const french = institution.defaultLanguage === "fr";
  return {
    id: "/",
    name: "Libroware",
    short_name: "Libroware",
    description: french ? "La bibliothèque, dans votre poche." : "Your library, in your pocket.",
    lang: institution.defaultLanguage,
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#FAFAF8",
    theme_color: institution.primaryColor,
    icons: [
      { src: "/logo192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/logo512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
