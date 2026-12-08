/**
 * Creates a staff or member account from the command line.
 *
 *   npm run create-user -- --role=ADMIN --email=admin@univ.cm
 *   node dist/scripts/create-user.js --role=LIBRARIAN --email=... --firstName=... --lastName=...
 *
 * Without --password a random one is generated and printed once. The account
 * must change it at first login.
 */

import "dotenv/config";
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import bcrypt from "bcryptjs";
import { PrismaClient, type Role } from "@prisma/client";

const ROLES: readonly Role[] = ["ADMIN", "LIBRARIAN", "USER"];

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      role: { type: "string", default: "ADMIN" },
      email: { type: "string" },
      password: { type: "string" },
      firstName: { type: "string" },
      lastName: { type: "string" },
    },
  });

  const role = (values.role ?? "ADMIN").toUpperCase() as Role;
  if (!ROLES.includes(role)) fail(`--role must be one of ${ROLES.join(", ")}`);
  if (!values.email) fail("--email is required");
  if (values.password && values.password.length < 8) fail("--password must be at least 8 characters");

  // 16 random bytes: a 22-character base64url string.
  const password = values.password ?? randomBytes(16).toString("base64url");
  const firstName = values.firstName ?? (role === "ADMIN" ? "Admin" : role === "LIBRARIAN" ? "Librarian" : "Member");
  const lastName = values.lastName ?? "User";

  const prisma = new PrismaClient();
  try {
    const existing = await prisma.user.findUnique({ where: { email: values.email } });
    if (existing) fail(`An account already exists for ${values.email}`);

    const user = await prisma.user.create({
      data: {
        email: values.email,
        password: await bcrypt.hash(password, 10),
        firstName,
        lastName,
        role,
        requiresPasswordChange: true,
      },
    });
    console.log(`Created ${user.role} account`);
    console.log(`  Email:    ${user.email}`);
    console.log(`  Password: ${password}   (must be changed at first login)`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => fail(`create-user failed: ${(err as Error).message}`));
