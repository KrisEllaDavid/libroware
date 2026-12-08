/**
 * Cloudinary image uploads. Configured from CLOUDINARY_URL
 * (cloudinary://API_KEY:API_SECRET@CLOUD_NAME).
 *
 * Kept as an optional storage driver; local storage becomes the default in Phase 3.
 */

import { v2 as cloudinary, type UploadApiOptions, type UploadApiResponse } from "cloudinary";

cloudinary.config({ secure: true });

export type ImageFolder = "profile_pictures" | "book_covers";

const LIMITS: Record<ImageFolder, { width: number; height: number }> = {
  profile_pictures: { width: 500, height: 500 },
  book_covers: { width: 800, height: 1200 },
};

export async function uploadImage(
  base64Image: string,
  folder: ImageFolder = "profile_pictures",
  options: UploadApiOptions = {},
): Promise<UploadApiResponse> {
  if (!process.env.CLOUDINARY_URL) {
    throw new Error("Image upload is not configured on this server (CLOUDINARY_URL is not set)");
  }
  const imageData = base64Image.replace(/^data:image\/\w+;base64,/, "");
  try {
    return await cloudinary.uploader.upload(`data:image/jpeg;base64,${imageData}`, {
      folder,
      resource_type: "image",
      transformation: [{ ...LIMITS[folder], crop: "limit" }, { quality: "auto:good" }],
      ...options,
    });
  } catch (err) {
    console.error("[cloudinary] upload failed:", err);
    throw new Error(`Image upload failed: ${(err as Error).message}`);
  }
}
