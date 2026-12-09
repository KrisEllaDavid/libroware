/**
 * Images still at outside addresses: covers found by ISBN lookup, and covers
 * and photos uploaded to Cloudinary by earlier versions. They are copied into
 * storage once the server can reach them, so reading the catalogue never
 * depends on another host. On a network without internet the addresses wait
 * and are tried again later; nothing is lost.
 *
 * Runs a minute after start-up and every 30 minutes, a few seconds after a
 * book is saved with an outside cover, and when an admin asks (Settings).
 *
 * The addresses come from staff (the book form), not from members. What
 * comes back is kept only if it decodes as an image, and is re-encoded
 * before it is stored.
 */

import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import sharp from "sharp";
import type { Db } from "../../db.js";
import { photoJpeg } from "../avatars.js";
import { coverJpeg } from "../covers.js";
import { MAX_IMAGE_BYTES, MAX_PIXELS } from "../images.js";
import { sweepStampedCopies } from "../ebooks/access.js";
import { deleteFile, saveFile, sweepOrphans, sweepUploads } from "./files.js";

const BATCH = 25;
const FETCH_TIMEOUT_MS = 15_000;
/** How long an address that failed waits before it is tried again, by failure count. */
const RETRY_AFTER_MS = [15 * 60_000, 60 * 60_000, 6 * 3_600_000, 24 * 3_600_000];
const INTERVAL_MS = 30 * 60_000;
/** Two addresses in a row out of reach: the server is offline, stop for now. */
const OFFLINE_AFTER = 2;

interface Pending {
  kind: "cover" | "photo";
  id: string;
  url: string;
}

export interface CopyResult {
  copied: number;
  /** Addresses that no longer give an image (gone, or a placeholder): cleared. */
  dropped: number;
  /** Addresses that failed this time; they are tried again later. */
  failed: number;
  /** Outside addresses still waiting to be copied. */
  remaining: number;
  /** The run stopped because the outside hosts could not be reached. */
  offline: boolean;
}

/** Failures per address, kept in memory: a restart tries everything again. */
const failures = new Map<string, { count: number; retryAt: number }>();

/** No route, no DNS, or no answer in time. */
class Unreachable extends Error {}
/** The address answers, but will never give a cover. */
class Gone extends Error {}

async function download(url: string): Promise<Buffer> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { Accept: "image/*" } });
  } catch (err) {
    throw new Unreachable((err as Error).message);
  }
  if (res.status === 404 || res.status === 410) throw new Gone(`HTTP ${res.status}`);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

  // Read with a cap: a missing or false Content-Length must not fill memory.
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of Readable.fromWeb(res.body as ReadableStream)) {
    total += (chunk as Buffer).length;
    if (total > MAX_IMAGE_BYTES) throw new Error("larger than 5 MB");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function copyOne(db: Db, item: Pending): Promise<void> {
  const bytes = await download(item.url);
  let image: Buffer;
  try {
    const { width = 0, height = 0 } = await sharp(bytes, { limitInputPixels: MAX_PIXELS }).metadata();
    // OpenLibrary answers "no cover" with a one-pixel image.
    if (width < 16 || height < 16) throw new Gone(`a ${width}×${height} placeholder`);
    image = item.kind === "cover" ? await coverJpeg(bytes) : await photoJpeg(bytes);
  } catch (err) {
    if (err instanceof Gone) throw err;
    // Not an image: perhaps a proxy's or captive portal's page. Try again later.
    throw new Error(`not an image (${(err as Error).message})`);
  }

  const file = await saveFile(db, item.kind === "cover" ? "COVER" : "PHOTO", image, "image/jpeg");
  // Only if the address is still the one copied: an edit made meanwhile wins.
  const { count } =
    item.kind === "cover"
      ? await db.book.updateMany({
          where: { id: item.id, coverImage: item.url, coverFileId: null },
          data: { coverFileId: file.id, coverImage: null },
        })
      : await db.user.updateMany({
          where: { id: item.id, profilePicture: item.url, photoFileId: null },
          data: { photoFileId: file.id, profilePicture: null },
        });
  if (count === 0) await deleteFile(db, file.id);
}

async function dropAddress(db: Db, item: Pending): Promise<void> {
  if (item.kind === "cover") {
    await db.book.updateMany({ where: { id: item.id, coverImage: item.url }, data: { coverImage: null } });
  } else {
    await db.user.updateMany({ where: { id: item.id, profilePicture: item.url }, data: { profilePicture: null } });
  }
}

const remoteCovers = { coverFileId: null, coverImage: { startsWith: "http" } };
const remotePhotos = { photoFileId: null, profilePicture: { startsWith: "http" } };

/** Outside addresses not copied yet. */
export async function countRemoteImages(db: Db): Promise<number> {
  const [covers, photos] = await Promise.all([
    db.book.count({ where: remoteCovers }),
    db.user.count({ where: remotePhotos }),
  ]);
  return covers + photos;
}

async function run(db: Db, retryNow: boolean): Promise<CopyResult> {
  if (retryNow) failures.clear();
  const now = Date.now();
  const [books, users] = await Promise.all([
    db.book.findMany({ where: remoteCovers, select: { id: true, coverImage: true }, orderBy: { updatedAt: "desc" }, take: 500 }),
    db.user.findMany({ where: remotePhotos, select: { id: true, profilePicture: true }, orderBy: { updatedAt: "desc" }, take: 500 }),
  ]);
  const pending: Pending[] = [
    ...books.map((b) => ({ kind: "cover" as const, id: b.id, url: b.coverImage ?? "" })),
    ...users.map((u) => ({ kind: "photo" as const, id: u.id, url: u.profilePicture ?? "" })),
  ].filter((item) => (failures.get(item.url)?.retryAt ?? 0) <= now);

  const result: CopyResult = { copied: 0, dropped: 0, failed: 0, remaining: 0, offline: false };
  let unreachable = 0;
  for (const item of pending.slice(0, BATCH)) {
    try {
      await copyOne(db, item);
      failures.delete(item.url);
      result.copied++;
      unreachable = 0;
    } catch (err) {
      if (err instanceof Gone) {
        console.warn(`[storage] ${item.kind} ${item.id}: ${item.url} gives no image (${err.message}); address cleared`);
        await dropAddress(db, item);
        failures.delete(item.url);
        result.dropped++;
        continue;
      }
      const count = (failures.get(item.url)?.count ?? 0) + 1;
      const wait = RETRY_AFTER_MS[Math.min(count, RETRY_AFTER_MS.length) - 1] ?? INTERVAL_MS;
      failures.set(item.url, { count, retryAt: Date.now() + wait });
      result.failed++;
      if (err instanceof Unreachable) {
        if (++unreachable >= OFFLINE_AFTER) {
          result.offline = true;
          break;
        }
      } else {
        unreachable = 0;
        console.warn(`[storage] could not copy ${item.kind} ${item.id} from ${item.url}: ${(err as Error).message}`);
      }
    }
  }
  result.remaining = await countRemoteImages(db);
  return result;
}

let running: Promise<CopyResult> | null = null;

/** Copies a batch of outside images. One run at a time: a second caller shares the first's. */
export function copyRemoteImages(db: Db, { retryNow = false } = {}): Promise<CopyResult> {
  running ??= run(db, retryNow).finally(() => {
    running = null;
  });
  return running;
}

function report(result: CopyResult): void {
  if (result.copied || result.dropped) {
    console.log(`[storage] copied ${result.copied} outside image(s) into storage; ${result.remaining} left`);
  }
}

export function startRemoteCopier(db: Db): void {
  const tick = () => {
    copyRemoteImages(db)
      .then(report)
      .catch((err: unknown) => console.error("[storage] copying outside images failed:", (err as Error).message));
    // Housekeeping: files nothing uses, uploads cut off, stamped copies nobody reads.
    Promise.all([sweepOrphans(db), sweepUploads(), sweepStampedCopies()]).catch((err: unknown) =>
      console.error("[storage] housekeeping failed:", (err as Error).message),
    );
  };
  setTimeout(tick, 60_000).unref();
  setInterval(tick, INTERVAL_MS).unref();
}

let soon: NodeJS.Timeout | null = null;

/** After a book is saved with an outside cover: copy it in a few seconds, not half an hour. */
export function copySoon(db: Db): void {
  if (soon) return;
  soon = setTimeout(() => {
    soon = null;
    copyRemoteImages(db)
      .then(report)
      .catch((err: unknown) => console.error("[storage] copying outside images failed:", (err as Error).message));
  }, 3_000);
  soon.unref();
}
