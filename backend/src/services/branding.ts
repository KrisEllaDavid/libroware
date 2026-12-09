/**
 * The institution's logo, shown inside the app beside Libroware's own mark.
 * Libroware's name and icons never change; the institution adds its logo and
 * colours.
 *
 * An uploaded image (PNG, JPEG, WebP, GIF or SVG) is stored as one PNG,
 * trimmed and at most 512 px across, at STORAGE_ROOT/branding/logo.png and
 * served at /files/branding/logo.png. Nothing uploaded is served as-is, so an
 * SVG cannot carry script to the browser.
 */

import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { Institution } from "@prisma/client";
import sharp from "sharp";
import { config } from "../config.js";
import { MAX_PIXELS, readImage, replaceFile } from "./images.js";

export const BRANDING_DIR = path.join(config.storageRoot, "branding");
export const BRANDING_URL = "/files/branding";

const LOGO_FILE = "logo.png";

/** Stores an uploaded image as the logo, replacing any before. */
export async function saveLogo(data: string): Promise<void> {
  const { bytes, format } = await readImage(
    data,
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
  logo = await sharp(logo)
    .resize(512, 512, { fit: "inside", withoutEnlargement: format !== "svg" })
    .png()
    .toBuffer();

  await mkdir(BRANDING_DIR, { recursive: true });
  await replaceFile(path.join(BRANDING_DIR, LOGO_FILE), logo);
}

export async function deleteLogo(): Promise<void> {
  await rm(path.join(BRANDING_DIR, LOGO_FILE), { force: true });
}

/** The logo's URL, versioned so browsers fetch a new logo when it changes. */
export function logoUrl(updatedAt: Date): string {
  return `${BRANDING_URL}/${LOGO_FILE}?v=${updatedAt.getTime()}`;
}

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
