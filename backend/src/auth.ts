/**
 * Session tokens and the httpOnly cookie that carries them.
 *
 * The web app authenticates with the cookie. Electron cannot rely on it
 * (SameSite=Strict blocks a cookie set for the server's origin from being sent
 * from the app's own scheme), so it sends the same token as a Bearer header.
 */

import type { Request, Response, CookieOptions } from "express";
import jwt from "jsonwebtoken";
import type { Role } from "@prisma/client";
import { config } from "./config.js";

const COOKIE_NAME = "auth_token";
const SESSION_TTL = "7d";

const cookieOptions: CookieOptions = {
  httpOnly: true,
  sameSite: "strict",
  secure: config.cookieSecure,
  maxAge: 7 * 24 * 60 * 60 * 1000, // matches SESSION_TTL
  path: "/",
};

export interface SessionUser {
  id: string;
  email: string | null;
  role: Role;
  requiresPasswordChange: boolean | null;
}

export interface Viewer {
  userId: string;
  role: Role;
}

export function signSessionToken(user: SessionUser): string {
  return jwt.sign(
    {
      userId: user.id,
      email: user.email,
      role: user.role,
      requiresPasswordChange: user.requiresPasswordChange,
    },
    config.jwtSecret,
    { expiresIn: SESSION_TTL },
  );
}

/** Null for a missing, expired or forged token: those simply mean "signed out". */
export function verifySessionToken(token: string | null | undefined): Viewer | null {
  if (!token) return null;
  try {
    const claim = jwt.verify(token, config.jwtSecret) as { userId?: unknown; role?: unknown };
    if (typeof claim.userId !== "string" || typeof claim.role !== "string") return null;
    return { userId: claim.userId, role: claim.role as Role };
  } catch {
    return null;
  }
}

/** When a valid token stops being valid, in ms since the epoch. */
export function sessionExpiry(token: string): number | null {
  const claim = jwt.decode(token) as { exp?: unknown } | null;
  return typeof claim?.exp === "number" ? claim.exp * 1000 : null;
}

export function tokenFromRequest(req: Request): string | null {
  const cookieToken = (req.cookies as Record<string, string> | undefined)?.[COOKIE_NAME];
  if (cookieToken) return cookieToken;
  const header = req.get("authorization");
  const match = header ? /^Bearer\s+(.+)$/i.exec(header.trim()) : null;
  return match?.[1] ?? null;
}

export function setAuthCookie(res: Response | undefined, token: string): void {
  res?.cookie(COOKIE_NAME, token, cookieOptions);
}

export function clearAuthCookie(res: Response | undefined): void {
  res?.clearCookie(COOKIE_NAME, { path: "/" });
}
