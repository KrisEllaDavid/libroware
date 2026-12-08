import type { Notification, NotificationType, Prisma } from "@prisma/client";
import type { DbTx } from "../../db.js";
import { getInstitution } from "../../services/institution.js";
import { type Ctx, type Page, page, requireUser, userError } from "../context.js";

export interface NewNotification {
  type: NotificationType;
  title: string;
  message: string;
  link?: string | null;
  data?: Prisma.InputJsonValue | null;
}

/**
 * Creates one in-app notification. Never throws: a notification is a side
 * effect, and failing to write one must not roll back the loan or return that
 * triggered it.
 */
export async function createNotification(
  prisma: DbTx,
  notification: NewNotification & { userId: string },
): Promise<Notification | null> {
  const { userId, type, title, message, link, data } = notification;
  try {
    return await prisma.notification.create({
      data: {
        userId,
        type,
        title,
        message,
        read: false,
        ...(link != null && { link }),
        ...(data != null && { data }),
      },
    });
  } catch (err) {
    console.error("[notifications] failed to create notification:", (err as Error).message);
    return null;
  }
}

/** Notifies every active admin and librarian. */
export async function createNotificationsForStaff(prisma: DbTx, notification: NewNotification): Promise<void> {
  const staff = await prisma.user.findMany({
    where: { role: { in: ["ADMIN", "LIBRARIAN"] }, deletedAt: null },
    select: { id: true },
  });
  await Promise.all(staff.map((s) => createNotification(prisma, { ...notification, userId: s.id })));
}

/** Hides fine notices once an institution has switched fines off. */
async function visibleTo(ctx: Ctx, userId: string): Promise<Prisma.NotificationWhereInput> {
  const { finesEnabled } = await getInstitution(ctx.prisma);
  return finesEnabled ? { userId } : { userId, type: { not: "FINE_ISSUED" } };
}

export const notificationResolvers = {
  Query: {
    notifications: async (_: unknown, args: Page & { unreadOnly?: boolean | null }, ctx: Ctx) => {
      const { userId } = requireUser(ctx);
      return ctx.prisma.notification.findMany({
        where: { ...(await visibleTo(ctx, userId)), ...(args.unreadOnly && { read: false }) },
        orderBy: { createdAt: "desc" },
        ...page(args, 30),
      });
    },

    unreadNotificationsCount: async (_: unknown, __: unknown, ctx: Ctx) => {
      if (!ctx.userId) return 0;
      return ctx.prisma.notification.count({ where: { ...(await visibleTo(ctx, ctx.userId)), read: false } });
    },
  },

  Mutation: {
    markNotificationRead: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      const { userId } = requireUser(ctx);
      const notification = await ctx.prisma.notification.findUnique({ where: { id } });
      if (!notification || notification.userId !== userId) throw userError("Notification not found");
      return ctx.prisma.notification.update({ where: { id }, data: { read: true } });
    },

    markAllNotificationsRead: async (_: unknown, __: unknown, ctx: Ctx) => {
      const { userId } = requireUser(ctx);
      await ctx.prisma.notification.updateMany({ where: { userId, read: false }, data: { read: true } });
      return true;
    },
  },
};
