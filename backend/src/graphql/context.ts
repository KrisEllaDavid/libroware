/**
 * Per-request GraphQL context and the access guards every resolver uses.
 *
 * Error messages are kept word for word from the original API: the frontend's
 * offline replay queue matches on some of them to decide whether a queued
 * mutation is a conflict or worth retrying.
 */

import type { Response } from "express";
import { GraphQLError } from "graphql";
import type { Role } from "@prisma/client";
import type { Db } from "../db.js";

export interface Ctx {
  prisma: Db;
  userId: string | null;
  role: Role | null;
  res: Response | undefined;
  /** Caller's address (IPv6 grouped by /56), for per-address throttling. */
  ip: string;
}

/** What a resolver receives once a guard has passed. */
export interface AuthedCtx extends Ctx {
  userId: string;
  role: Role;
}

export const STAFF_ROLES: readonly Role[] = ["ADMIN", "LIBRARIAN"];

export const isStaff = (role: Role | null): boolean => role !== null && STAFF_ROLES.includes(role);

export function unauthenticated(): GraphQLError {
  return new GraphQLError("Not authenticated", { extensions: { code: "UNAUTHENTICATED" } });
}

export function forbidden(message = "Not authorized"): GraphQLError {
  return new GraphQLError(message, { extensions: { code: "FORBIDDEN" } });
}

/** A business-rule failure the user can act on (not found, not available, ...). */
export function userError(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: "BAD_USER_INPUT" } });
}

export function requireUser(ctx: Ctx): AuthedCtx {
  if (!ctx.userId || !ctx.role) throw unauthenticated();
  return ctx as AuthedCtx;
}

export function requireStaff(ctx: Ctx, message?: string): AuthedCtx {
  const authed = requireUser(ctx);
  if (!isStaff(authed.role)) throw forbidden(message);
  return authed;
}

export function requireAdmin(ctx: Ctx, message?: string): AuthedCtx {
  const authed = requireUser(ctx);
  if (authed.role !== "ADMIN") throw forbidden(message);
  return authed;
}

/** The record's owner or any staff member. */
export function requireSelfOrStaff(ctx: Ctx, ownerId: string, message?: string): AuthedCtx {
  const authed = requireUser(ctx);
  if (authed.userId !== ownerId && !isStaff(authed.role)) throw forbidden(message);
  return authed;
}

/** Pagination arguments shared by every list query. */
export interface Page {
  skip?: number | null;
  take?: number | null;
}

const MAX_TAKE = 200;

/** Clamps paging so a client cannot ask for the whole table in one request. */
export function page(args: Page, defaultTake: number): { skip: number; take: number } {
  const skip = Math.max(0, args.skip ?? 0);
  const take = Math.min(MAX_TAKE, Math.max(1, args.take ?? defaultTake));
  return { skip, take };
}
