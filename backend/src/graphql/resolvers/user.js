const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const {
  loginPerAccount,
  loginPerAddress,
  signupPerAddress,
  tooManyAttempts,
} = require("../../services/attempts");

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) throw new Error("JWT_SECRET environment variable is required");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const COOKIE_OPTS = {
  httpOnly: true,
  sameSite: "strict",
  // Enable secure flag only when HTTPS is in use. Set COOKIE_SECURE=true in .env
  // once you have a TLS certificate (see SERVER_CONFIG.md §7).
  secure: process.env.COOKIE_SECURE === "true",
  maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days — matches JWT expiry
  path: "/",
};

function setAuthCookie(res, token) {
  if (res) res.cookie("auth_token", token, COOKIE_OPTS);
}

module.exports = {
  Query: {
    me: async (_, __, { userId, prisma }) => {
      if (!userId) return null;
      return prisma.user.findUnique({ where: { id: userId } });
    },

    user: async (_, { id }, { userId, prisma }) => {
      if (!userId) throw new Error("Not authenticated");
      const user = await prisma.user.findUnique({ where: { id } });
      if (!user || user.deletedAt) return null;
      return user;
    },

    users: async (_, { skip = 0, take = 10, search }, { userId, role, prisma }) => {
      if (!userId) throw new Error("Not authenticated");
      if (role !== "ADMIN" && role !== "LIBRARIAN")
        throw new Error("Not authorized");
      return prisma.user.findMany({
        where: {
          deletedAt: null,
          ...(search && {
            OR: [
              { firstName: { contains: search, mode: "insensitive" } },
              { lastName:  { contains: search, mode: "insensitive" } },
              { email:     { contains: search, mode: "insensitive" } },
            ],
          }),
        },
        skip,
        take,
        orderBy: { createdAt: "desc" },
      });
    },

    usersCount: async (_, { search }, { userId, role, prisma }) => {
      if (!userId) throw new Error("Not authenticated");
      if (role !== "ADMIN" && role !== "LIBRARIAN") throw new Error("Not authorized");
      return prisma.user.count({
        where: {
          deletedAt: null,
          ...(search && {
            OR: [
              { firstName: { contains: search, mode: "insensitive" } },
              { lastName:  { contains: search, mode: "insensitive" } },
              { email:     { contains: search, mode: "insensitive" } },
            ],
          }),
        },
      });
    },

    deletedUsers: async (_, { skip = 0, take = 50 }, { userId, role, prisma }) => {
      if (!userId) throw new Error("Not authenticated");
      if (role !== "ADMIN") throw new Error("Not authorized");
      return prisma.user.findMany({
        where:   { deletedAt: { not: null } },
        skip, take,
        orderBy: { deletedAt: "desc" },
      });
    },
  },

  Mutation: {
    signup: async (_, { input }, context) => {
      const { prisma } = context;
      if (!signupPerAddress.take(context.ip)) throw tooManyAttempts();
      const { email, password, firstName, lastName } = input;

      if (!EMAIL_REGEX.test(email)) throw new Error("Invalid email format");
      if (!password || password.length < 8)
        throw new Error("Password must be at least 8 characters");

      const existingUser = await prisma.user.findUnique({ where: { email } });
      if (existingUser)
        throw new Error("User already exists with this email");

      const hashedPassword = await bcrypt.hash(password, 10);
      const user = await prisma.user.create({
        data: {
          email,
          password: hashedPassword,
          firstName,
          lastName,
          requiresPasswordChange: true,
        },
      });

      const token = jwt.sign(
        {
          userId: user.id,
          email: user.email,
          role: user.role,
          requiresPasswordChange: user.requiresPasswordChange,
        },
        JWT_SECRET,
        { expiresIn: "7d" }
      );

      setAuthCookie(context.res, token);
      return { token, user };
    },

    login: async (_, { input }, context) => {
      const { prisma } = context;
      const { email, password } = input;

      // Charged up front; a correct password hands the attempts back.
      const accountKey = `${context.ip}:${String(email).toLowerCase()}`;
      if (!loginPerAccount.take(accountKey) || !loginPerAddress.take(context.ip)) {
        throw tooManyAttempts();
      }

      const user = await prisma.user.findUnique({ where: { email } });
      // One message for both failures, so the form does not reveal which
      // accounts exist; deleted accounts cannot sign in.
      const validPassword =
        user && !user.deletedAt && (await bcrypt.compare(password, user.password));
      if (!user || !validPassword) throw new Error("Invalid email or password");

      loginPerAccount.clear(accountKey);
      loginPerAddress.release(context.ip);

      const token = jwt.sign(
        {
          userId: user.id,
          email: user.email,
          role: user.role,
          requiresPasswordChange: user.requiresPasswordChange,
        },
        JWT_SECRET,
        { expiresIn: "7d" }
      );

      setAuthCookie(context.res, token);
      return { token, user };
    },

    logout: (_, __, { res }) => {
      if (res) res.clearCookie("auth_token", { path: "/" });
      return true;
    },

    createUser: async (_, { input }, { userId, role, prisma }) => {
      if (!userId) throw new Error("Not authenticated");
      if (role !== "ADMIN")
        throw new Error("Only admins can create users directly");

      const {
        email,
        password,
        firstName,
        lastName,
        role: newRole = "USER",
        profilePicture,
        requiresPasswordChange = true,
      } = input;

      if (!EMAIL_REGEX.test(email)) throw new Error("Invalid email format");
      if (!password || password.length < 8)
        throw new Error("Password must be at least 8 characters");

      const existingUser = await prisma.user.findUnique({ where: { email } });
      if (existingUser)
        throw new Error("User with this email already exists");

      const hashedPassword = await bcrypt.hash(password, 10);

      return prisma.user.create({
        data: {
          email,
          password: hashedPassword,
          firstName,
          lastName,
          role: newRole,
          profilePicture,
          requiresPasswordChange,
        },
      });
    },

    updateUser: async (_, { id, input }, { userId, role, prisma }) => {
      if (!userId) throw new Error("Not authenticated");
      const isAdmin = role === "ADMIN";
      const isSelf = userId === id;
      if (!isAdmin && !isSelf) throw new Error("Not authorized");

      const existingUser = await prisma.user.findUnique({ where: { id } });
      if (!existingUser || existingUser.deletedAt) throw new Error("User not found");

      // Only an admin changes roles, and never their own: that is how the last
      // admin locks everyone out.
      if (input.role != null && input.role !== existingUser.role) {
        if (!isAdmin) throw new Error("Only admins can change roles");
        if (isSelf) throw new Error("You cannot change your own role");
      }

      // Copy only what the caller may set. Spreading the whole input let any
      // member write their own role.
      const data = {};
      if (input.firstName != null) data.firstName = input.firstName;
      if (input.lastName != null) data.lastName = input.lastName;
      if (input.profilePicture !== undefined) data.profilePicture = input.profilePicture;
      if (isAdmin && input.role != null) data.role = input.role;

      if (input.email != null && input.email !== existingUser.email) {
        if (!EMAIL_REGEX.test(input.email))
          throw new Error("Invalid email format");
        const emailExists = await prisma.user.findUnique({
          where: { email: input.email },
        });
        if (emailExists) throw new Error("Email already in use");
        data.email = input.email;
      }

      if (input.password) {
        if (input.password.length < 8)
          throw new Error("Password must be at least 8 characters");
        if (isSelf) {
          // A voluntary change must prove the current password, so a session
          // left open on a shared machine cannot be used to take the account.
          // The forced first-login change is exempt: the user just signed in with it.
          if (!existingUser.requiresPasswordChange) {
            const ok = input.currentPassword
              ? await bcrypt.compare(input.currentPassword, existingUser.password)
              : false;
            if (!ok) throw new Error("Current password is incorrect");
          }
          data.requiresPasswordChange = false;
        } else if (input.requiresPasswordChange != null) {
          data.requiresPasswordChange = input.requiresPasswordChange;
        }
        data.password = await bcrypt.hash(input.password, 10);
      } else if (isAdmin && !isSelf && input.requiresPasswordChange != null) {
        data.requiresPasswordChange = input.requiresPasswordChange;
      }

      return prisma.user.update({ where: { id }, data });
    },

    deleteUser: async (_, { id }, { userId, role, prisma }) => {
      if (!userId) throw new Error("Not authenticated");
      if (role !== "ADMIN" && userId !== id)
        throw new Error("Not authorized");

      const user = await prisma.user.findUnique({ where: { id } });
      if (!user || user.deletedAt) throw new Error("User not found");

      return prisma.user.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
    },

    restoreUser: async (_, { id }, { userId, role, prisma }) => {
      if (!userId) throw new Error("Not authenticated");
      if (role !== "ADMIN") throw new Error("Only admins can restore users");

      const user = await prisma.user.findUnique({ where: { id } });
      if (!user) throw new Error("User not found");
      if (!user.deletedAt) throw new Error("User is not deleted");

      return prisma.user.update({ where: { id }, data: { deletedAt: null } });
    },

    hardDeleteUser: async (_, { id }, { userId, role, prisma }) => {
      if (!userId) throw new Error("Not authenticated");
      if (role !== "ADMIN") throw new Error("Only admins can permanently delete users");

      const user = await prisma.user.findUnique({ where: { id } });
      if (!user) throw new Error("User not found");

      return prisma.$transaction(async (tx) => {
        await tx.fine.deleteMany({ where: { userId: id } });
        await tx.reservation.deleteMany({ where: { userId: id } });
        await tx.borrow.deleteMany({ where: { userId: id } });
        await tx.review.deleteMany({ where: { userId: id } });
        return tx.user.delete({ where: { id } });
      });
    },

  },

  User: {
    borrowedBooks: async (parent, _, { prisma }) => {
      return prisma.borrow.findMany({ where: { userId: parent.id } });
    },
    requiresPasswordChange: (parent) => {
      return parent.requiresPasswordChange === null
        ? false
        : parent.requiresPasswordChange;
    },
    activeBorrowCount: (parent, _, { prisma }) =>
      prisma.borrow.count({
        where: { userId: parent.id, status: { in: ["BORROWED", "OVERDUE"] } },
      }),
    overdueBorrowCount: (parent, _, { prisma }) =>
      prisma.borrow.count({
        where: { userId: parent.id, status: "OVERDUE" },
      }),
    outstandingFines: async (parent, _, { prisma }) => {
      const fines = await prisma.fine.findMany({
        where: { userId: parent.id, waived: false, paidAt: null },
        select: { amount: true },
      });
      return fines.reduce((sum, f) => sum + f.amount, 0);
    },
  },
};
