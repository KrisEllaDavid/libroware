/**
 * Configuration, read and validated once at boot.
 *
 * A missing or weak secret stops the process instead of quietly weakening a
 * check: a forged session token on an institution's LAN is a full takeover.
 * `dotenv/config` is imported first so `.env` is loaded before anything reads
 * `process.env` (loading it late is how the API used to crash in local dev).
 */

import "dotenv/config";
import path from "node:path";

export type Env = "development" | "production" | "test";

export interface SmtpConfig {
  host: string;
  port: number;
  user: string | undefined;
  pass: string | undefined;
  from: string;
}

export interface Config {
  env: Env;
  port: number;
  jwtSecret: string;
  /** Adds the Secure flag to the session cookie. Must be true behind HTTPS. */
  cookieSecure: boolean;
  /**
   * Extra browser origins allowed to call the API (the Vite dev server, a
   * desktop build pointed at another host). Pages served by the API's own
   * front, under any name or address, need no entry: see isSameOrigin.
   */
  allowedOrigins: string[];
  /** Where uploaded files live. A bind-mounted host folder in the appliance. */
  storageRoot: string;
  /**
   * Whether Cloudinary can be chosen as the storage driver. The SDK reads
   * CLOUDINARY_URL (cloudinary://KEY:SECRET@CLOUD) itself.
   */
  cloudinaryConfigured: boolean;
  /**
   * The one-time code the setup wizard asks for before it creates the first
   * administrator, so nobody else on the LAN can claim a fresh install.
   * Normalised to upper case without separators; null when not set.
   */
  setupCode: string | null;
  notificationCron: string;
  /** Null disables email entirely, which is normal on an isolated LAN. */
  smtp: SmtpConfig | null;
}

class ConfigError extends Error {
  override name = "ConfigError";
}

const PLACEHOLDERS = ["replace-with", "your-", "changeme", "secret-key"];

function readEnv(): Env {
  const value = process.env.NODE_ENV ?? "development";
  if (value === "development" || value === "production" || value === "test") return value;
  throw new ConfigError(`NODE_ENV must be development, production or test (got "${value}").`);
}

function readJwtSecret(env: Env): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new ConfigError("Refusing to start: JWT_SECRET is not set. It signs every session.");
  }
  if (env === "production") {
    if (secret.length < 32) {
      throw new ConfigError("Refusing to start: JWT_SECRET must be at least 32 characters in production.");
    }
    if (PLACEHOLDERS.some((p) => secret.toLowerCase().includes(p))) {
      throw new ConfigError("Refusing to start: JWT_SECRET is still the placeholder from .env.example.");
    }
  }
  return secret;
}

/** "abcd-2345" and "ABCD 2345" are the same code. */
export function normaliseSetupCode(code: string | null | undefined): string | null {
  const clean = (code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return clean || null;
}

function readInt(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new ConfigError(`${key} must be a number (got "${raw}").`);
  return value;
}

function readSmtp(): SmtpConfig | null {
  const host = process.env.SMTP_HOST;
  if (!host) return null;
  const user = process.env.SMTP_USER || undefined;
  return {
    host,
    port: readInt("SMTP_PORT", 587),
    user,
    pass: process.env.SMTP_PASS || undefined,
    from: process.env.SMTP_FROM || user || `libroware@${host}`,
  };
}

function load(): Config {
  const env = readEnv();
  return {
    env,
    port: readInt("PORT", 4000),
    jwtSecret: readJwtSecret(env),
    cookieSecure: process.env.COOKIE_SECURE === "true",
    allowedOrigins: (process.env.ALLOWED_ORIGINS ?? "http://localhost:3000")
      .split(",")
      .map((o) => o.trim())
      .filter(Boolean),
    storageRoot: path.resolve(process.env.STORAGE_ROOT || "./data"),
    cloudinaryConfigured: /^cloudinary:\/\/[^:]+:[^@]+@.+/.test(process.env.CLOUDINARY_URL ?? ""),
    setupCode: normaliseSetupCode(process.env.SETUP_CODE),
    notificationCron: process.env.NOTIFICATION_CRON || "0 8 * * *",
    smtp: readSmtp(),
  };
}

export const config: Config = load();
