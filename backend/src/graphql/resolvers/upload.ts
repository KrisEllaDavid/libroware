/**
 * Image uploads (profile pictures, book covers), sent as base64 strings.
 *
 * Still Cloudinary-only: the storage driver layer (local disk by default,
 * Cloudinary as an option) replaces this in Phase 3.
 */

import { type Ctx, requireSelfOrStaff, requireStaff, requireUser, userError } from "../context.js";
import { uploadImage } from "../../utils/cloudinary.js";

type UploadType = "PROFILE_PICTURE" | "BOOK_COVER";

async function setProfilePicture(ctx: Ctx, userId: string, image: string) {
  const user = await ctx.prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw userError("User not found");

  const { secure_url } = await uploadImage(image, "profile_pictures");
  const updated = await ctx.prisma.user.update({
    where: { id: userId },
    data: { profilePicture: secure_url },
  });
  return { success: true, message: "Profile picture uploaded successfully", url: secure_url, user: updated };
}

export const uploadResolvers = {
  Mutation: {
    uploadProfilePicture: (_: unknown, args: { userId: string; imageData: string }, ctx: Ctx) => {
      const viewer = requireUser(ctx);
      if (viewer.userId !== args.userId && viewer.role !== "ADMIN") {
        throw userError("Not authorized to update this user's profile picture");
      }
      return setProfilePicture(ctx, args.userId, args.imageData);
    },

    uploadFile: async (_: unknown, args: { file: string; type: UploadType; id: string }, ctx: Ctx) => {
      switch (args.type) {
        case "PROFILE_PICTURE":
          requireSelfOrStaff(ctx, args.id, "Not authorized to update this user's profile picture");
          return setProfilePicture(ctx, args.id, args.file);

        case "BOOK_COVER": {
          requireStaff(ctx, "Not authorized to update book covers");
          const book = await ctx.prisma.book.findUnique({ where: { id: args.id } });
          if (!book) throw userError("Book not found");

          const { secure_url } = await uploadImage(args.file, "book_covers");
          const updated = await ctx.prisma.book.update({
            where: { id: args.id },
            data: { coverImage: secure_url },
          });
          return { success: true, message: "Book cover uploaded successfully", url: secure_url, book: updated };
        }

        default:
          throw userError("Invalid upload type");
      }
    },
  },
};
