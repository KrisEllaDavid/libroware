/**
 * Live updates: open screens learn, within a moment, that something they show
 * has changed, and fetch it again instead of waiting for a reload.
 *
 * Every write goes through the Prisma extension in db.ts, which notes here the
 * kind of record written and, for a member's own records, whose it is. One
 * request's notes are published when that request has finished, so the change
 * is committed before any screen asks for it. Writes made outside a request
 * (the scheduler, the image copier) are gathered for a moment, then published.
 *
 * Only changes someone made are announced: a write that changed nothing, and
 * the bookkeeping a query does as it reads (marking loans overdue), are not.
 * Announcing those would loop: the refetch reads, the read writes, the write
 * is announced, and every open screen asks again, for ever.
 *
 * Each signed-in tab holds one stream, GET /events. Staff hear of every
 * change; members of changes to the catalogue and the library's settings, and
 * to their own records. An event names only the kinds of record that changed,
 * never what they hold: screens ask the API again, through its usual checks.
 */

import type { Request, RequestHandler, Response } from "express";
import { sessionExpiry, tokenFromRequest, verifySessionToken } from "../auth.js";
import type { Db } from "../db.js";
import { isStaff } from "../graphql/context.js";
import { accountRole } from "./session.js";

/** What everyone signed in can see: the catalogue and the library's settings. */
const SHARED = new Set([
  "Book", "Author", "Category", "EbookFile", "Review",
  "Institution", "LoanRule", "AcademicUnit", "AcademicLevel",
]);

/** One member's records, seen by them and by staff. A User row is its own. */
const PERSONAL = new Set(["User", "Borrow", "Reservation", "Fine", "Notification", "Bookmark"]);

/**
 * Never announced: reading positions are saved every few pages, a file comes
 * with the record that shows it, and the audit log is written beside every
 * change it records. An import is saved at every correction and every batch;
 * its own screen follows it (the members it writes are announced as usual).
 * A model in none of these lists is announced to staff.
 */
const QUIET = new Set(["ReadingProgress", "StoredFile", "AuditLog", "ImportJob", "ImportColumn"]);

const WRITES = new Set([
  "create", "createMany", "createManyAndReturn",
  "update", "updateMany", "updateManyAndReturn", "upsert",
  "delete", "deleteMany",
]);

interface Audience {
  kind: "shared" | "personal" | "staff";
  owners: Set<string>;
  /** A personal write whose owner could not be told: every member hears of it. */
  anyOwner: boolean;
}

/** The kinds of record that one request, or one burst of background work, changed. */
export class ChangeSet {
  private readonly models = new Map<string, Audience>();
  private muted = false;
  private published = false;

  get empty(): boolean {
    return this.muted || this.models.size === 0;
  }

  /** For a request that only reads: what it writes on the way is not announced. */
  mute(): void {
    this.muted = true;
  }

  /** Whose accounts (User rows) changed; `any` when that could not be told. */
  accounts(): { ids: Set<string>; any: boolean } | null {
    const audience = this.models.get("User");
    return audience ? { ids: audience.owners, any: audience.anyOwner } : null;
  }

  /** True the first time only: a request's changes are announced once. */
  claim(): boolean {
    if (this.published || this.empty) return false;
    this.published = true;
    return true;
  }

  /** `null` among the owners: a write whose owner is unknown. */
  add(model: string, owners: (string | null)[]): void {
    if (this.muted || QUIET.has(model)) return;
    let audience = this.models.get(model);
    if (!audience) {
      const kind = SHARED.has(model) ? "shared" : PERSONAL.has(model) ? "personal" : "staff";
      audience = { kind, owners: new Set(), anyOwner: false };
      this.models.set(model, audience);
    }
    if (audience.kind !== "personal") return;
    if (owners.length === 0) audience.anyOwner = true;
    for (const owner of owners) {
      if (owner) audience.owners.add(owner);
      else audience.anyOwner = true;
    }
  }

  /**
   * What this viewer may hear of, and whether it touches their own records
   * (their screen then refreshes at once; otherwise within a second, so that
   * a busy desk does not have every phone on campus ask at the same instant).
   */
  forViewer(userId: string, staff: boolean): { models: string[]; mine: boolean } {
    const models: string[] = [];
    let mine = staff;
    for (const [model, audience] of this.models) {
      if (audience.kind === "shared") models.push(model);
      else if (staff) models.push(model);
      else if (audience.kind === "personal" && (audience.anyOwner || audience.owners.has(userId))) {
        models.push(model);
        mine = true;
      }
    }
    return { models, mine };
  }
}

/** Whose records a write touched: a User row's own id, or a record's userId. */
function ownersOf(model: string, args: unknown, result: unknown): (string | null)[] {
  const key = model === "User" ? "id" : "userId";
  const read = (row: unknown): string | null => {
    const value = row && typeof row === "object" ? (row as Record<string, unknown>)[key] : undefined;
    return typeof value === "string" ? value : null;
  };
  if (Array.isArray(result)) return result.map(read);
  // A count (updateMany, deleteMany) has no rows; its filter may still name the owner.
  return [read(result) ?? read((args as { where?: unknown } | undefined)?.where)];
}

// ── Background writes ────────────────────────────────────────────────────────

const QUIET_MS = 400;
const MOST_MS = 3_000;
let background: ChangeSet | null = null;
let backgroundTimer: NodeJS.Timeout | null = null;
let backgroundSince = 0;

/** Publishes background writes once they pause, or after a few seconds of them. */
function noteBackground(): ChangeSet {
  const now = Date.now();
  if (!background) {
    background = new ChangeSet();
    backgroundSince = now;
  }
  if (backgroundTimer) clearTimeout(backgroundTimer);
  const wait = Math.max(0, Math.min(QUIET_MS, backgroundSince + MOST_MS - now));
  backgroundTimer = setTimeout(() => {
    const changes = background;
    background = null;
    backgroundTimer = null;
    if (changes) publish(changes);
  }, wait);
  backgroundTimer.unref();
  return background;
}

/**
 * Called by the Prisma extension after every operation. `changes` is the
 * current request's set; without one, the write is background work.
 */
export function noteWrite(
  changes: ChangeSet | undefined,
  model: string,
  operation: string,
  args: unknown,
  result: unknown,
): void {
  if (!WRITES.has(operation) || QUIET.has(model)) return;
  // Nothing matched (an updateMany with no rows to change): nothing to announce.
  if (Array.isArray(result) ? result.length === 0 : (result as { count?: unknown } | null)?.count === 0) return;
  (changes ?? noteBackground()).add(model, ownersOf(model, args, result));
}

// ── Streams ──────────────────────────────────────────────────────────────────

interface Stream {
  userId: string;
  staff: boolean;
  res: Response;
  close: () => void;
}

const streams = new Set<Stream>();

/** Enough for a phone, a laptop and a few tabs; past it, the oldest goes. */
const STREAMS_PER_USER = 8;
/** Below nginx's and most proxies' idle timeouts, and the client's 60 s watchdog. */
const HEARTBEAT_MS = 25_000;

function send(stream: Stream, event: string, data: unknown): void {
  const { res } = stream;
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** Set by eventsRoute: where to read an account's current role. */
let accountsDb: Db | null = null;

/**
 * A stream whose account changed hears from then on as the account now is:
 * staff or member, or not at all once it is deleted (the tab then finds
 * itself signed out when it reconnects).
 */
async function recheck(changed: { ids: Set<string>; any: boolean }): Promise<void> {
  const db = accountsDb;
  if (!db) return;
  const affected = [...streams].filter((s) => changed.any || changed.ids.has(s.userId));
  const roles = new Map<string, ReturnType<typeof accountRole>>();
  for (const stream of affected) {
    if (!roles.has(stream.userId)) roles.set(stream.userId, accountRole(db, stream.userId));
    const role = await roles.get(stream.userId);
    if (role) stream.staff = isStaff(role);
    else stream.close();
  }
}

/** Tells every stream that may hear of these changes (once per set). */
export function publish(changes: ChangeSet): void {
  if (!changes.claim()) return;
  for (const stream of streams) {
    const { models, mine } = changes.forViewer(stream.userId, stream.staff);
    if (models.length > 0) send(stream, "change", { models, mine });
  }
  const accounts = changes.accounts();
  if (accounts) {
    recheck(accounts).catch((err: unknown) => console.error("[live] could not recheck accounts:", (err as Error).message));
  }
}

/** GET /events: a text/event-stream held open while the tab is visible. */
export function eventsRoute(db: Db): RequestHandler {
  accountsDb = db;
  return (req, res, next) => {
    open(db, req, res).catch(next);
  };
}

async function open(db: Db, req: Request, res: Response): Promise<void> {
  const token = tokenFromRequest(req);
  const claimed = verifySessionToken(token);
  const role = claimed ? await accountRole(db, claimed.userId) : null;
  if (!token || !claimed || !role) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }
  // The tab may have gone while the account was read.
  if (req.destroyed || res.writableEnded) return;
  const viewer = { userId: claimed.userId, role };

  res.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    // nginx passes each event on at once instead of filling a buffer first.
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  req.socket.setNoDelay(true);

  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(": ping\n\n");
  }, HEARTBEAT_MS);
  // The stream ends with the session; the client then finds itself signed out.
  const expiresAt = sessionExpiry(token);
  const expiry = expiresAt ? setTimeout(() => res.end(), Math.max(0, expiresAt - Date.now())) : null;

  const stream: Stream = {
    userId: viewer.userId,
    staff: isStaff(viewer.role),
    res,
    close: () => {
      if (!res.writableEnded) res.end();
    },
  };

  const own = [...streams].filter((s) => s.userId === viewer.userId);
  if (own.length >= STREAMS_PER_USER) own[0]?.close();
  streams.add(stream);

  req.on("close", () => {
    clearInterval(heartbeat);
    if (expiry) clearTimeout(expiry);
    streams.delete(stream);
  });

  send(stream, "ready", {});
}

/** Ends every stream, so the server can stop: open ones would hold it up. */
export function closeStreams(): void {
  for (const stream of streams) stream.close();
}
