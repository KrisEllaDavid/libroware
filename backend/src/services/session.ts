/**
 * Who is signed in, as of now.
 *
 * A session token says who someone is; what they may do comes from their
 * account as it stands, read on every request. An admin who changes a role or
 * deletes an account therefore takes effect at once, not when the person's
 * token (valid for 7 days) runs out: a deleted account is simply signed out.
 */

import type { Request } from "express";
import type { Role } from "@prisma/client";
import { tokenFromRequest, verifySessionToken, type Viewer } from "../auth.js";
import type { Db } from "../db.js";

/**
 * The account behind a user id, if it may still be used: its current role.
 * A deleted or inactive account is signed out everywhere.
 */
export async function accountRole(db: Db, userId: string): Promise<Role | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { role: true, deletedAt: true, inactiveAt: true },
  });
  return user && !user.deletedAt && !user.inactiveAt ? user.role : null;
}

/** The request's signed-in user with their current role, or null. */
export async function sessionViewer(db: Db, req: Request): Promise<Viewer | null> {
  const claimed = verifySessionToken(tokenFromRequest(req));
  if (!claimed) return null;
  const role = await accountRole(db, claimed.userId);
  return role ? { userId: claimed.userId, role } : null;
}
