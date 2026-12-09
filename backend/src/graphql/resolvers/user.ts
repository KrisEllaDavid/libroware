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
  email: string;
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
}

function userSearch({ search, category }: UserFilter): Prisma.UserWhereInput {
  const term = search?.trim();
  // "Ada Lovelace" matches first and last name together, in either order.
  const words = term ? term.split(/\s+/).slice(0, 4) : [];
  return {
    deletedAt: null,
    ...(category && { category }),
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
      const viewer = requireStaff(ctx, "Only library staff can create accounts");
      const role = input.role ?? "USER";
      if (role !== "USER" && viewer.role !== "ADMIN") throw forbidden("Only admins can create staff accounts");

      const email = input.email.trim();
      if (!EMAIL_REGEX.test(email)) throw userError("Invalid email format");
      checkPassword(input.password);
      const firstName = input.firstName.trim();
      const lastName = input.lastName.trim();
      if (!firstName || !lastName) throw userError("Enter the first and last name");

      const existing = await ctx.prisma.user.findUnique({ where: { email } });
      if (existing) throw userError("User with this email already exists");
      const record = memberRecord(input, null);
      await checkMatriculeFree(ctx.prisma, record.matricule, null);
      await checkAcademicLinks(ctx.prisma, record);

      return ctx.prisma.user
        .create({
          data: {
            ...(record as Prisma.UserUncheckedCreateInput),
            email,
            password: await bcrypt.hash(input.password, 10),
            firstName,
            lastName,
            role,
            requiresPasswordChange: input.requiresPasswordChange ?? true,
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

      const email = input.email?.trim();
      if (email && email !== existing.email) {
        if (!EMAIL_REGEX.test(email)) throw userError("Invalid email format");
        const taken = await ctx.prisma.user.findUnique({ where: { email } });
        if (taken) throw userError("Email already in use");
        data.email = email;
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
      } else if (manages && !isSelf && input.requiresPasswordChange != null) {
        data.requiresPasswordChange = input.requiresPasswordChange;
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
