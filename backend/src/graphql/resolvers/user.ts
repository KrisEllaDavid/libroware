import bcrypt from "bcryptjs";
import { type MemberCategory, Prisma, type Role, type User } from "@prisma/client";
import { clearAuthCookie, setAuthCookie, signSessionToken } from "../../auth.js";
import {
  loginPerAccount,
  loginPerAddress,
  signupPerAddress,
  tooManyAttempts,
} from "../../services/attempts.js";
import { checkAcademicLinks } from "../../services/academicStructure.js";
import { photoUrl } from "../../services/avatars.js";
import { forgetReaderCopies } from "../../services/ebooks/access.js";
import { deleteFile } from "../../services/storage/files.js";
import { getInstitution } from "../../services/institution.js";
import { HELD_STATUSES, getLoanRule } from "../../services/loanRules.js";
import {
  type MemberRecordInput,
  STAFF_ONLY_FIELDS,
  checkMatriculeFree,
  memberRecord,
} from "../../services/memberRecord.js";
import {
  type Ctx,
  type Page,
  forbidden,
  isStaff,
  page,
  requireAdmin,
  requireStaff,
  requireUser,
  userError,
} from "../context.js";

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;

interface UserCreateInput extends MemberRecordInput {
  email?: string | null;
  password: string;
  firstName: string;
  lastName: string;
  role?: Role | null;
  profilePicture?: string | null;
  requiresPasswordChange?: boolean | null;
}

interface UserUpdateInput extends MemberRecordInput {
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

interface UserFilter {
  search?: string | null;
  category?: MemberCategory | null;
  status?: "ACTIVE" | "INACTIVE" | null;
}

/** When a password set by the library stops working if unchanged. */
export async function initialPasswordExpiry(db: Ctx["prisma"]): Promise<Date> {
  const { initialPasswordDays } = await getInstitution(db);
  return new Date(Date.now() + initialPasswordDays * 86_400_000);
}

/** The account someone signs in to: by email if it looks like one, else by matricule. */
export async function accountFor(db: Ctx["prisma"], identifier: string): Promise<User | null> {
  if (identifier.includes("@")) {
    return (
      (await db.user.findUnique({ where: { email: identifier } })) ??
      (await db.user.findFirst({ where: { email: { equals: identifier, mode: "insensitive" } }, orderBy: { createdAt: "asc" } }))
    );
  }
  const matricule = identifier.replace(/\s+/g, "").toUpperCase();
  return matricule ? db.user.findUnique({ where: { matricule } }) : null;
}

/** An email to keep: trimmed, checked, or null when left blank. */
function emailOrNull(value: string | null | undefined): string | null {
  const email = value?.trim() ?? "";
  if (!email) return null;
  if (!EMAIL_REGEX.test(email)) throw userError("Invalid email format");
  return email;
}

function userSearch({ search, category, status }: UserFilter): Prisma.UserWhereInput {
  const term = search?.trim();
  // "Ada Lovelace" matches first and last name together, in either order.
  const words = term ? term.split(/\s+/).slice(0, 4) : [];
  return {
    deletedAt: null,
    ...(category && { category }),
    ...(status === "ACTIVE" && { inactiveAt: null }),
    ...(status === "INACTIVE" && { inactiveAt: { not: null } }),
    ...(term && {
      AND: words.map((word) => ({
        OR: [
          { firstName: { contains: word, mode: "insensitive" as const } },
          { lastName: { contains: word, mode: "insensitive" as const } },
          { email: { contains: word, mode: "insensitive" as const } },
          { matricule: { contains: word.replace(/\s+/g, ""), mode: "insensitive" as const } },
          { phone: { contains: word } },
        ],
      })),
    }),
  };
}

/**
 * Whether the viewer keeps this person's record: admins keep everyone's,
 * librarians keep members' (not other staff accounts') and their own.
 */
export function canManage(viewer: { userId: string; role: Role | null }, target: { id: string; role: Role }): boolean {
  if (viewer.role === "ADMIN") return true;
  if (viewer.role === "LIBRARIAN") return target.role === "USER" || target.id === viewer.userId;
  return false;
}

/** A unique-constraint failure on the matricule, from two saves racing. */
function matriculeTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
    throw userError("Another person already has this matricule");
  }
  throw err;
}

/** Record fields: shown to the person themselves and to library staff, never to other members. */
const PRIVATE_FIELDS = [
  "matricule",
  "gender",
  "nationality",
  "phone",
  "level",
  "fieldOfStudy",
  "department",
  "position",
  "organisation",
  "idNumber",
] as const;

const privateFieldResolvers = Object.fromEntries(
  PRIVATE_FIELDS.map((field) => [
    field,
    (parent: User, _: unknown, ctx: Ctx) =>
      ctx.userId === parent.id || isStaff(ctx.role) ? parent[field] : null,
  ]),
);

const TEXT_FIELDS = {
  LEVEL: "level",
  FIELD_OF_STUDY: "fieldOfStudy",
  DEPARTMENT: "department",
  POSITION: "position",
  ORGANISATION: "organisation",
} as const;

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

    users: (_: unknown, args: Page & UserFilter, ctx: Ctx) => {
      requireStaff(ctx);
      return ctx.prisma.user.findMany({
        where: userSearch(args),
        ...page(args, 10),
        orderBy: { createdAt: "desc" },
      });
    },

    usersCount: (_: unknown, args: UserFilter, ctx: Ctx) => {
      requireStaff(ctx);
      return ctx.prisma.user.count({ where: userSearch(args) });
    },

    // Values already used for a field, offered while typing so "L2" is not
    // also entered as "l2" or "Licence 2".
    memberFieldValues: async (_: unknown, { field }: { field: keyof typeof TEXT_FIELDS }, ctx: Ctx) => {
      requireStaff(ctx);
      const column = TEXT_FIELDS[field];
      const rows = await ctx.prisma.user.findMany({
        where: { deletedAt: null, [column]: { not: null } },
        distinct: [column],
        select: { [column]: true },
        orderBy: { [column]: "asc" },
        take: 300,
      });
      return rows.map((row) => (row as unknown as Record<string, string>)[column]);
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
      const { password, firstName, lastName } = input;
      // Someone signing themselves up has no matricule on file: their email is how they sign in.
      const email = input.email?.trim() ?? "";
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

    login: async (
      _: unknown,
      { input }: { input: { identifier?: string | null; email?: string | null; password: string } },
      ctx: Ctx,
    ) => {
      // Email or matricule; `email` is what older clients send.
      const identifier = (input.identifier ?? input.email ?? "").trim().slice(0, 254);
      if (!identifier) throw userError("Enter your email or matricule");
      // Charged up front; a correct password hands the attempts back.
      const accountKey = `${ctx.ip}:${identifier.toLowerCase()}`;
      if (!loginPerAccount.take(accountKey) || !loginPerAddress.take(ctx.ip)) throw tooManyAttempts();

      const user = await accountFor(ctx.prisma, identifier);
      // One message for both failures, so the form does not reveal which accounts exist.
      const valid = user && !user.deletedAt && (await bcrypt.compare(input.password, user.password));
      if (!user || !valid) throw userError("Invalid email, matricule or password");

      // Past the password, saying why is safe: only the account holder gets here.
      if (user.inactiveAt) throw userError("This account is inactive. Ask the library to reactivate it.");
      if (user.requiresPasswordChange && user.passwordExpiresAt && user.passwordExpiresAt < new Date()) {
        throw userError("This password has expired because it was never changed. Ask the library for a new one.");
      }

      loginPerAccount.clear(accountKey);
      loginPerAddress.release(ctx.ip);
      return startSession(ctx, user);
    },

    logout: (_: unknown, __: unknown, ctx: Ctx) => {
      clearAuthCookie(ctx.res);
      return true;
    },

    createUser: async (_: unknown, { input }: { input: UserCreateInput }, ctx: Ctx) => {
      const viewer = requireStaff(ctx, "Only library staff can create accounts");
      const role = input.role ?? "USER";
      if (role !== "USER" && viewer.role !== "ADMIN") throw forbidden("Only admins can create staff accounts");

      const email = emailOrNull(input.email);
      checkPassword(input.password);
      const firstName = input.firstName.trim();
      const lastName = input.lastName.trim();
      if (!firstName || !lastName) throw userError("Enter the first and last name");

      if (email && (await ctx.prisma.user.findUnique({ where: { email } }))) {
        throw userError("User with this email already exists");
      }
      const record = memberRecord(input, null);
      // Something to sign in with.
      if (!email && !record.matricule) throw userError("Enter an email or a matricule: the person signs in with one of them");
      await checkMatriculeFree(ctx.prisma, record.matricule, null);
      await checkAcademicLinks(ctx.prisma, record);

      const mustChange = input.requiresPasswordChange ?? true;
      return ctx.prisma.user
        .create({
          data: {
            ...(record as Prisma.UserUncheckedCreateInput),
            email,
            password: await bcrypt.hash(input.password, 10),
            firstName,
            lastName,
            role,
            requiresPasswordChange: mustChange,
            passwordExpiresAt: mustChange ? await initialPasswordExpiry(ctx.prisma) : null,
          },
        })
        .catch(matriculeTaken);
    },

    updateUser: async (_: unknown, { id, input }: { id: string; input: UserUpdateInput }, ctx: Ctx) => {
      const viewer = requireUser(ctx);
      const isAdmin = viewer.role === "ADMIN";
      const isSelf = viewer.userId === id;

      const existing = await ctx.prisma.user.findUnique({ where: { id } });
      if (!existing || existing.deletedAt) {
        if (!isStaff(viewer.role) && !isSelf) throw forbidden();
        throw userError("User not found");
      }
      const manages = canManage(viewer, existing);
      if (!manages && !isSelf) throw forbidden();

      // The record is the library's: a member may change their own phone, not
      // their matricule, class or category.
      if (!manages && STAFF_ONLY_FIELDS.some((field) => input[field] !== undefined)) {
        throw forbidden("Only library staff can change these details");
      }

      // Only an admin changes roles, and never their own: that is how the last
      // admin locks everyone out.
      if (input.role != null && input.role !== existing.role) {
        if (!isAdmin) throw forbidden("Only admins can change roles");
        if (isSelf) throw userError("You cannot change your own role");
      }

      const data: Prisma.UserUncheckedUpdateInput = memberRecord(input, existing);
      if (input.firstName != null) {
        if (!input.firstName.trim()) throw userError("Enter the first name");
        data.firstName = input.firstName.trim();
      }
      if (input.lastName != null) {
        if (!input.lastName.trim()) throw userError("Enter the last name");
        data.lastName = input.lastName.trim();
      }
      // Photos are set by uploading one; here they can only be removed.
      if (input.profilePicture === null) {
        data.profilePicture = null;
        data.photoFileId = null;
      }
      if (isAdmin && input.role != null) data.role = input.role;
      await checkMatriculeFree(ctx.prisma, data.matricule as string | null | undefined, id);
      await checkAcademicLinks(ctx.prisma, data);

      if (input.email !== undefined) {
        const email = emailOrNull(input.email);
        if (email !== existing.email) {
          if (email && (await ctx.prisma.user.findUnique({ where: { email } }))) throw userError("Email already in use");
          data.email = email;
        }
      }
      // Whatever changed, the person keeps something to sign in with.
      const matriculeAfter = data.matricule !== undefined ? data.matricule : existing.matricule;
      const emailAfter = data.email !== undefined ? data.email : existing.email;
      if (!emailAfter && !matriculeAfter) {
        throw userError("Enter an email or a matricule: the person signs in with one of them");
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
          data.passwordExpiresAt = null;
        } else {
          // Set by staff: like a new account's, it must be changed, and lapses if it is not.
          const mustChange = input.requiresPasswordChange ?? true;
          data.requiresPasswordChange = mustChange;
          data.passwordExpiresAt = mustChange ? await initialPasswordExpiry(ctx.prisma) : null;
        }
        data.password = await bcrypt.hash(input.password, 10);
      } else if (manages && !isSelf && input.requiresPasswordChange != null) {
        data.requiresPasswordChange = input.requiresPasswordChange;
        if (!input.requiresPasswordChange) data.passwordExpiresAt = null;
      }

      const updated = await ctx.prisma.user.update({ where: { id }, data }).catch(matriculeTaken);
      if (data.photoFileId === null) await deleteFile(ctx.prisma, existing.photoFileId);
      return updated;
    },

    deleteUser: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      const viewer = requireUser(ctx);
      if (viewer.role !== "ADMIN" && viewer.userId !== id) throw forbidden();

      const user = await ctx.prisma.user.findUnique({ where: { id } });
      if (!user || user.deletedAt) throw userError("User not found");

      return ctx.prisma.user.update({ where: { id }, data: { deletedAt: new Date() } });
    },

    setUserInactive: async (_: unknown, { id, inactive }: { id: string; inactive: boolean }, ctx: Ctx) => {
      const viewer = requireStaff(ctx, "Only library staff can deactivate accounts");
      const user = await ctx.prisma.user.findUnique({ where: { id } });
      if (!user || user.deletedAt) throw userError("User not found");
      if (!canManage(viewer, user)) throw forbidden();
      if (inactive && user.id === viewer.userId) throw userError("You cannot deactivate your own account");
      if (inactive === !!user.inactiveAt) return user;
      return ctx.prisma.user.update({ where: { id }, data: { inactiveAt: inactive ? new Date() : null } });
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

      const deleted = await ctx.prisma.$transaction(async (tx) => {
        await tx.fine.deleteMany({ where: { userId: id } });
        await tx.reservation.deleteMany({ where: { userId: id } });
        await tx.borrow.deleteMany({ where: { userId: id } });
        await tx.review.deleteMany({ where: { userId: id } });
        return tx.user.delete({ where: { id } });
      });
      await deleteFile(ctx.prisma, user.photoFileId);
      await forgetReaderCopies(id);
      return deleted;
    },
  },

  User: {
    ...privateFieldResolvers,

    profilePicture: (parent: User) => photoUrl(parent),

    loanRule: (parent: User, _: unknown, ctx: Ctx) => getLoanRule(ctx.prisma, parent.category),

    borrowedBooks: (parent: User, _: unknown, ctx: Ctx) =>
      ctx.prisma.borrow.findMany({ where: { userId: parent.id } }),

    requiresPasswordChange: (parent: User) => parent.requiresPasswordChange ?? false,

    inactiveAt: (parent: User, _: unknown, ctx: Ctx) =>
      ctx.userId === parent.id || isStaff(ctx.role) ? parent.inactiveAt : null,

    // Staff only: when a password they set lapses, if it is still unchanged.
    passwordExpiresAt: (parent: User, _: unknown, ctx: Ctx) =>
      isStaff(ctx.role) && parent.requiresPasswordChange ? parent.passwordExpiresAt : null,

    heldLoanCount: (parent: User, _: unknown, ctx: Ctx) =>
      ctx.prisma.borrow.count({ where: { userId: parent.id, status: { in: HELD_STATUSES } } }),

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
