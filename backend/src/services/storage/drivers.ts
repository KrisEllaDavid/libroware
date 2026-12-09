/**
 * Storage drivers: where a stored file's bytes are kept.
 *
 * A driver only moves bytes under a key it is given. The StoredFile table
 * (./files.ts) records which driver holds each file, so switching the
 * institution's driver changes where new files go and nothing else: older
 * files are still read from wherever they were put.
 *
 *  · LOCAL (default): files under STORAGE_ROOT, a host folder that the
 *    appliance's backup script archives.
 *  · CLOUDINARY: kept from earlier versions, for schools that already use it.
 *    Files are uploaded as private ("authenticated") raw assets and always
 *    read back through this server, so the browser never talks to Cloudinary
 *    and the access checks stay here.
 *  · S3-compatible object storage (MinIO) is planned; it slots in here.
 */

import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { StorageDriver as DriverName } from "@prisma/client";
import { v2 as cloudinary } from "cloudinary";
import { config } from "../../config.js";

/** An inclusive byte range, as in an HTTP Range header. */
export interface ByteRange {
  start: number;
  end: number;
}

export interface StorageDriver {
  readonly name: DriverName;
  /** Stores the bytes under a new key. Keys are never reused, so nothing is overwritten. */
  put(key: string, body: Buffer | Readable, mime: string): Promise<void>;
  /** The bytes, or a range of them. Rejects with MissingFileError if they are gone. */
  getStream(key: string, range?: ByteRange): Promise<Readable>;
  /** Removes the bytes. Bytes that are already gone are not an error. */
  delete(key: string): Promise<void>;
  /** The size of the stored bytes, or null if they are gone. */
  stat(key: string): Promise<{ size: number } | null>;
}

export class MissingFileError extends Error {
  override name = "MissingFileError";
  constructor(key: string) {
    super(`Stored file is missing: ${key}`);
  }
}

const isNotFound = (err: unknown) => (err as NodeJS.ErrnoException).code === "ENOENT";

class LocalDriver implements StorageDriver {
  readonly name = "LOCAL" as const;

  constructor(private readonly root: string) {}

  /** Keys are generated, never typed by a user; this check makes sure of it. */
  path(key: string): string {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new Error(`Storage key leaves the storage folder: ${key}`);
    return full;
  }

  async put(key: string, body: Buffer | Readable): Promise<void> {
    const target = this.path(key);
    await mkdir(path.dirname(target), { recursive: true });
    // Written under a temporary name and renamed: a crash mid-write never
    // leaves half a file under a key the database points at.
    const temp = `${target}.${randomBytes(6).toString("hex")}.part`;
    try {
      await pipeline(Buffer.isBuffer(body) ? Readable.from([body]) : body, createWriteStream(temp, { flags: "wx" }));
      await rename(temp, target);
    } catch (err) {
      await rm(temp, { force: true });
      throw err;
    }
  }

  async getStream(key: string, range?: ByteRange): Promise<Readable> {
    // Opened here, so a missing file is reported before any response is sent.
    const handle = await open(this.path(key), "r").catch((err: unknown) => {
      throw isNotFound(err) ? new MissingFileError(key) : err;
    });
    return handle.createReadStream(range ? { start: range.start, end: range.end } : {});
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  async stat(key: string): Promise<{ size: number } | null> {
    try {
      const info = await stat(this.path(key));
      return info.isFile() ? { size: info.size } : null;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }
}

cloudinary.config({ secure: true });

/** Private raw assets: useless without a URL this server signs. */
const CLOUDINARY_ASSET = { resource_type: "raw", type: "authenticated" } as const;
/** One Cloudinary account can serve several installations, or other apps. */
const publicId = (key: string) => `libroware/${key}`;
/** How long to wait for Cloudinary to start answering. The transfer itself is not timed. */
const CONNECT_TIMEOUT_MS = 20_000;

/** Cuts a range out of a whole file, for a server that ignored the Range header. */
function slice({ start, end }: ByteRange): Transform {
  let position = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const from = Math.max(start - position, 0);
      const to = Math.min(end + 1 - position, chunk.length);
      position += chunk.length;
      done(null, to > from ? chunk.subarray(from, to) : undefined);
    },
  });
}

class CloudinaryDriver implements StorageDriver {
  readonly name = "CLOUDINARY" as const;

  async put(key: string, body: Buffer | Readable): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const upload = cloudinary.uploader.upload_stream(
        { ...CLOUDINARY_ASSET, public_id: publicId(key), overwrite: false },
        (err, result) => (err || !result ? reject(new Error(`Cloudinary upload failed: ${err?.message ?? "no answer"}`)) : resolve()),
      );
      const source = Buffer.isBuffer(body) ? Readable.from([body]) : body;
      source.on("error", reject).pipe(upload);
    });
  }

  async getStream(key: string, range?: ByteRange): Promise<Readable> {
    const url = cloudinary.url(publicId(key), { ...CLOUDINARY_ASSET, sign_url: true });
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), CONNECT_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(url, {
        headers: range ? { Range: `bytes=${range.start}-${range.end}` } : {},
        signal: abort.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 404) throw new MissingFileError(key);
    if (!res.ok || !res.body) throw new Error(`Cloudinary answered ${res.status} for ${key}`);
    const stream = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
    return range && res.status !== 206 ? stream.pipe(slice(range)) : stream;
  }

  async delete(key: string): Promise<void> {
    await cloudinary.uploader.destroy(publicId(key), { ...CLOUDINARY_ASSET, invalidate: true });
  }

  async stat(key: string): Promise<{ size: number } | null> {
    try {
      const resource = await cloudinary.api.resource(publicId(key), CLOUDINARY_ASSET);
      return { size: resource.bytes };
    } catch (err) {
      if ((err as { error?: { http_code?: number } }).error?.http_code === 404) return null;
      throw err;
    }
  }
}

export const localDriver = new LocalDriver(config.storageRoot);
const cloudinaryDriver = new CloudinaryDriver();

/** The drivers this server can write to: Cloudinary only when CLOUDINARY_URL is set. */
export function availableDrivers(): DriverName[] {
  return config.cloudinaryConfigured ? ["LOCAL", "CLOUDINARY"] : ["LOCAL"];
}

/** The driver that holds a file, whether or not it can still take new ones. */
export function driverFor(name: DriverName): StorageDriver {
  return name === "CLOUDINARY" ? cloudinaryDriver : localDriver;
}
