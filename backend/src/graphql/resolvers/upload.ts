/**
 * Image uploads, sent as base64 strings, kept as stored files
 * (services/storage). Each kind is re-encoded before it is stored.
 */

import { type Ctx, forbidden, requireStaff, requireUser, userError } from "../context.js";
import { setPhoto, photoUrl } from "../../services/avatars.js";
import { coverUrl, setCover } from "../../services/covers.js";
import { bytesFromDataUrl } from "../../services/images.js";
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

  const updated = await setPhoto(ctx.prisma, user, bytesFromDataUrl(image));
  return { success: true, message: "Profile picture uploaded successfully", url: photoUrl(updated), user: updated };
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
          if (!book || book.deletedAt) throw userError("Book not found");

          const updated = await setCover(ctx.prisma, book, bytesFromDataUrl(args.file));
          return { success: true, message: "Book cover uploaded successfully", url: coverUrl(updated), book: updated };
        }

        default:
          throw userError("Invalid upload type");
      }
    },
  },
};
