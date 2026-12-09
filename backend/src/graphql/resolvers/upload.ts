/**
 * Image uploads, sent as base64 strings.
 *
 * Profile photos are kept on this server (services/avatars). Book covers are
 * still Cloudinary-only, until the storage drivers of Phase 3.
 */

import { type Ctx, forbidden, requireStaff, requireUser, userError } from "../context.js";
import { uploadImage } from "../../utils/cloudinary.js";
import { saveAvatar } from "../../services/avatars.js";
import { canManage } from "./user.js";

type UploadType = "PROFILE_PICTURE" | "BOOK_COVER";

/** Anyone may set their own photo; staff set the photos of the people whose records they keep. */
async function setProfilePicture(ctx: Ctx, userId: string, image: string) {
  const viewer = requireUser(ctx);
  const user = await ctx.prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.deletedAt) {
    if (viewer.userId !== userId) throw forbidden("Not authorized to update this user's profile picture");
    throw userError("User not found");
  }
  if (viewer.userId !== userId && !canManage(viewer, user)) {
    throw forbidden("Not authorized to update this user's profile picture");
  }

  const url = await saveAvatar(userId, image);
  const updated = await ctx.prisma.user.update({ where: { id: userId }, data: { profilePicture: url } });
  return { success: true, message: "Profile picture uploaded successfully", url, user: updated };
}

export const uploadResolvers = {
  Mutation: {
    uploadProfilePicture: (_: unknown, args: { userId: string; imageData: string }, ctx: Ctx) =>
      setProfilePicture(ctx, args.userId, args.imageData),

    uploadFile: async (_: unknown, args: { file: string; type: UploadType; id: string }, ctx: Ctx) => {
      switch (args.type) {
        case "PROFILE_PICTURE":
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
