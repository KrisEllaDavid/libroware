/**
 * The ZIP of an e-books import, kept at STORAGE_ROOT/imports/<import id>.zip
 * from upload until the import has run (or is deleted): the books are taken
 * out of it when the import runs, and a run cut short carries on from it.
 * It is on this server's disk whatever the storage driver, like uploads
 * being checked.
 */

import { mkdir, readdir, rename, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { config } from "../../config.js";
import type { Db } from "../../db.js";

/** A ZIP of e-books: a shelf's worth over the LAN, uploaded in a few minutes. */
export const MAX_ARCHIVE_BYTES = 4 * 1024 * 1024 * 1024;

/** Room the disk must keep beside an upload: the ZIP, then the books taken out of it. */
export const roomNeeded = (bytes: number) => bytes * 2 + 256 * 1024 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const folder = () => path.join(config.storageRoot, "imports");

export function archivePath(jobId: string): string {
  if (!UUID.test(jobId)) throw new Error(`Not an import id: ${jobId}`);
  return path.join(folder(), `${jobId}.zip`);
}

/** Moves an upload checked in STORAGE_ROOT/tmp to where its import keeps it. */
export async function keepArchive(uploaded: string, jobId: string): Promise<void> {
  await mkdir(folder(), { recursive: true });
  await rename(uploaded, archivePath(jobId));
}

export async function removeArchive(jobId: string): Promise<void> {
  await rm(archivePath(jobId), { force: true });
}

/** Its size, or null when it is no longer there. */
export async function archiveSize(jobId: string): Promise<number | null> {
  const info = await stat(archivePath(jobId)).catch(() => null);
  return info?.isFile() ? info.size : null;
}

/** Bytes free where files are stored, or null if the system will not say. */
export async function freeSpace(): Promise<number | null> {
  try {
    await mkdir(config.storageRoot, { recursive: true });
    const fs = await statfs(config.storageRoot);
    return Number(fs.bavail) * Number(fs.bsize);
  } catch {
    return null;
  }
}

/** ZIPs whose import has run or is gone: what a run or a delete cut short left behind. */
export async function sweepArchives(db: Db): Promise<number> {
  const names = await readdir(folder()).catch(() => [] as string[]);
  const ids = names.filter((n) => n.endsWith(".zip")).map((n) => n.slice(0, -4)).filter((id) => UUID.test(id));
  if (!ids.length) return 0;
  const waiting = await db.importJob.findMany({
    where: { id: { in: ids }, status: { in: ["DRAFT", "RUNNING", "FAILED"] } },
    select: { id: true },
  });
  const keep = new Set(waiting.map((j) => j.id));
  let removed = 0;
  for (const id of ids) {
    if (keep.has(id)) continue;
    await removeArchive(id);
    removed++;
  }
  return removed;
}
