import bcrypt from "bcryptjs";
import type { Prisma, Role, User } from "@prisma/client";
import { clearAuthCookie, setAuthCookie, signSessionToken } from "../../auth.js";
import {
  loginPerAccount,
  loginPerAddress,
  signupPerAddress,
  tooManyAttempts,
} from "../../services/attempts.js";
import { getInstitution } from "../../services/institution.js";
import {
  type Ctx,
  type Page,
  forbidden,
  page,
  requireAdmin,
  requireStaff,
  requireUser,
  userError,
} from "../context.js";

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;

interface UserCreateInput {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  role?: Role | null;
  profilePicture?: string | null;
  requiresPasswordChange?: boolean | null;
}

interface UserUpdateInput {
  email?: string | null;
  password?: string | null;
  currentPassword?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  role?: Role | null;
  profilePicture?: string | null;
  requiresPasswordChange?: boolean | null;
}

export function checkPassword(password: string | null | undefined): asserts password is string {
  if (!password || password.length < MIN_PASSWORD) {
    throw userError(`Password must be at least ${MIN_PASSWORD} characters`);
  }
}

function userSearch(search: string | null | undefined): Prisma.UserWhereInput {
  return {
    deletedAt: null,
    ...(search && {
      OR: [
        { firstName: { contains: search, mode: "insensitive" } },
        { lastName: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
      ],
    }),
  };
}

export function startSession(ctx: Ctx, user: User) {
  const token = signSessionToken(user);
  setAuthCookie(ctx.res, token);
  return { token, user };
}

export const userResolvers = {
  Query: {
    me: (_: unknown, __: unknown, ctx: Ctx) => {
      if (!ctx.userId) return null;
      return ctx.prisma.user.findUnique({ where: { id: ctx.userId } });
    },

    user: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireUser(ctx);
      const user = await ctx.prisma.user.findUnique({ where: { id } });
      if (!user || user.deletedAt) return null;
      return user;
    },

    users: (_: unknown, args: Page & { search?: string | null }, ctx: Ctx) => {
      requireStaff(ctx);
      return ctx.prisma.user.findMany({
        where: userSearch(args.search),
        ...page(args, 10),
        orderBy: { createdAt: "desc" },
      });
    },

    usersCount: (_: unknown, { search }: { search?: string | null }, ctx: Ctx) => {
      requireStaff(ctx);
      return ctx.prisma.user.count({ where: userSearch(search) });
    },

    deletedUsers: (_: unknown, args: Page, ctx: Ctx) => {
      requireAdmin(ctx);
      return ctx.prisma.user.findMany({
        where: { deletedAt: { not: null } },
        ...page(args, 50),
        orderBy: { deletedAt: "desc" },
      });
    },
  },

  Mutation: {
    signup: async (_: unknown, { input }: { input: UserCreateInput }, ctx: Ctx) => {
      if (!signupPerAddress.take(ctx.ip)) throw tooManyAttempts();
      const { email, password, firstName, lastName } = input;
      if (!EMAIL_REGEX.test(email)) throw userError("Invalid email format");
      checkPassword(password);

      const existing = await ctx.prisma.user.findUnique({ where: { email } });
      if (existing) throw userError("User already exists with this email");

      // Self-registration always creates a plain member, whatever the input says.
      const user = await ctx.prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(password, 10),
          firstName,
          lastName,
          requiresPasswordChange: true,
        },
      });
      return startSession(ctx, user);
    },

    login: async (_: unknown, { input }: { input: { email: string; password: string } }, ctx: Ctx) => {
      // Charged up front; a correct password hands the attempts back.
      const accountKey = `${ctx.ip}:${input.email.toLowerCase()}`;
      if (!loginPerAccount.take(accountKey) || !loginPerAddress.take(ctx.ip)) throw tooManyAttempts();

      const user = await ctx.prisma.user.findUnique({ where: { email: input.email } });
      // One message for both failures, so the form does not reveal which accounts exist.
      const valid = user && !user.deletedAt && (await bcrypt.compare(input.password, user.password));
      if (!user || !valid) throw userError("Invalid email or password");

      loginPerAccount.clear(accountKey);
      loginPerAddress.release(ctx.ip);
      return startSession(ctx, user);
    },

    logout: (_: unknown, __: unknown, ctx: Ctx) => {
      clearAuthCookie(ctx.res);
      return true;
    },

    createUser: async (_: unknown, { input }: { input: UserCreateInput }, ctx: Ctx) => {
      requireAdmin(ctx, "Only admins can create users directly");
      if (!EMAIL_REGEX.test(input.email)) throw userError("Invalid email format");
      checkPassword(input.password);

      const existing = await ctx.prisma.user.findUnique({ where: { email: input.email } });
      if (existing) throw userError("User with this email already exists");

      return ctx.prisma.user.create({
        data: {
          email: input.email,
          password: await bcrypt.hash(input.password, 10),
          firstName: input.firstName,
          lastName: input.lastName,
          role: input.role ?? "USER",
          profilePicture: input.profilePicture ?? null,
          requiresPasswordChange: input.requiresPasswordChange ?? true,
        },
      });
    },

    updateUser: async (_: unknown, { id, input }: { id: string; input: UserUpdateInput }, ctx: Ctx) => {
      const viewer = requireUser(ctx);
      const isAdmin = viewer.role === "ADMIN";
      const isSelf = viewer.userId === id;
      if (!isAdmin && !isSelf) throw forbidden();

      const existing = await ctx.prisma.user.findUnique({ where: { id } });
      if (!existing || existing.deletedAt) throw userError("User not found");

      // Only an admin changes roles, and never their own: that is how the last
      // admin locks everyone out.
      if (input.role != null && input.role !== existing.role) {
        if (!isAdmin) throw forbidden("Only admins can change roles");
        if (isSelf) throw userError("You cannot change your own role");
      }

      const data: Prisma.UserUpdateInput = {};
      if (input.firstName != null) data.firstName = input.firstName;
      if (input.lastName != null) data.lastName = input.lastName;
      if (input.profilePicture !== undefined) data.profilePicture = input.profilePicture;
      if (isAdmin && input.role != null) data.role = input.role;

      if (input.email != null && input.email !== existing.email) {
        if (!EMAIL_REGEX.test(input.email)) throw userError("Invalid email format");
        const taken = await ctx.prisma.user.findUnique({ where: { email: input.email } });
        if (taken) throw userError("Email already in use");
        data.email = input.email;
      }

      if (input.password) {
        checkPassword(input.password);
        if (isSelf) {
          // A voluntary change must prove the current password, so a session
          // left open on a shared machine cannot be used to take the account.
          // The forced first-login change is exempt: the user just signed in with it.
          if (!existing.requiresPasswordChange) {
            const ok = input.currentPassword
              ? await bcrypt.compare(input.currentPassword, existing.password)
              : false;
            if (!ok) throw userError("Current password is incorrect");
          }
          data.requiresPasswordChange = false;
        } else if (input.requiresPasswordChange != null) {
          data.requiresPasswordChange = input.requiresPasswordChange;
        }
        data.password = await bcrypt.hash(input.password, 10);
      } else if (isAdmin && !isSelf && input.requiresPasswordChange != null) {
        data.requiresPasswordChange = input.requiresPasswordChange;
      }

      return ctx.prisma.user.update({ where: { id }, data });
    },

    deleteUser: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      const viewer = requireUser(ctx);
      if (viewer.role !== "ADMIN" && viewer.userId !== id) throw forbidden();

      const user = await ctx.prisma.user.findUnique({ where: { id } });
      if (!user || user.deletedAt) throw userError("User not found");

      return ctx.prisma.user.update({ where: { id }, data: { deletedAt: new Date() } });
    },

    restoreUser: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireAdmin(ctx, "Only admins can restore users");
      const user = await ctx.prisma.user.findUnique({ where: { id } });
      if (!user) throw userError("User not found");
      if (!user.deletedAt) throw userError("User is not deleted");
      return ctx.prisma.user.update({ where: { id }, data: { deletedAt: null } });
    },

    hardDeleteUser: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireAdmin(ctx, "Only admins can permanently delete users");
      const user = await ctx.prisma.user.findUnique({ where: { id } });
      if (!user) throw userError("User not found");

      return ctx.prisma.$transaction(async (tx) => {
        await tx.fine.deleteMany({ where: { userId: id } });
        await tx.reservation.deleteMany({ where: { userId: id } });
        await tx.borrow.deleteMany({ where: { userId: id } });
        await tx.review.deleteMany({ where: { userId: id } });
        return tx.user.delete({ where: { id } });
      });
    },
  },

  User: {
    borrowedBooks: (parent: User, _: unknown, ctx: Ctx) =>
      ctx.prisma.borrow.findMany({ where: { userId: parent.id } }),

    requiresPasswordChange: (parent: User) => parent.requiresPasswordChange ?? false,

    activeBorrowCount: (parent: User, _: unknown, ctx: Ctx) =>
      ctx.prisma.borrow.count({
        where: { userId: parent.id, status: { in: ["BORROWED", "OVERDUE"] } },
      }),

    overdueBorrowCount: (parent: User, _: unknown, ctx: Ctx) =>
      ctx.prisma.borrow.count({ where: { userId: parent.id, status: "OVERDUE" } }),

    outstandingFines: async (parent: User, _: unknown, ctx: Ctx) => {
      if (!(await getInstitution(ctx.prisma)).finesEnabled) return 0;
      const agg = await ctx.prisma.fine.aggregate({
        where: { userId: parent.id, waived: false, paidAt: null },
        _sum: { amount: true },
      });
      return agg._sum.amount ?? 0;
    },
  },
};
