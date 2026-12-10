/**
 * The first passwords an import gave, kept so that the admin can print slips
 * or export them later, encrypted so that a copy of the database alone does
 * not give them away.
 *
 * AES-256-GCM, with a key derived from JWT_SECRET (which never leaves the
 * server's environment). The passwords lapse on their own (passwordExpiresAt)
 * and are forgotten once they all have, or when the admin asks.
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { config } from "../../config.js";

/** A password given to one member by an import. */
export interface Credential {
  memberId: string;
  /** The row of the list it came from. */
  index: number;
  password: string;
}

let key: Buffer | null = null;
const credentialsKey = () =>
  (key ??= Buffer.from(hkdfSync("sha256", config.jwtSecret, "libroware", "import-credentials", 32)));

export function sealCredentials(list: Credential[]): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", credentialsKey(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(list), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

/** The list, or null when it cannot be opened (JWT_SECRET changed since). */
export function openCredentials(sealed: string): Credential[] | null {
  try {
    const bytes = Buffer.from(sealed, "base64");
    const decipher = createDecipheriv("aes-256-gcm", credentialsKey(), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const json = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
    return JSON.parse(json) as Credential[];
  } catch {
    return null;
  }
}
