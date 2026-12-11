/**
 * API wiring.
 *
 * Middleware order matters in two places:
 *  · `trust proxy` is set before anything reads `req.ip`: in production nginx
 *    sits in front, and without it every client looks like the proxy (one
 *    shared rate-limit bucket for the whole campus).
 *  · login and signup are throttled in their resolvers (services/attempts.ts),
 *    not here: middleware only sees the operation name the client chose.
 */

import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, mkdir } from "node:fs/promises";
import { ApolloServer } from "@apollo/server";
import { expressMiddleware } from "@as-integrations/express4";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Request, type RequestHandler } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { tokenFromRequest, type Viewer } from "./auth.js";
import { config } from "./config.js";
import { auditContext, db, disconnectDb } from "./db.js";
import type { Ctx } from "./graphql/context.js";
import { resolvers } from "./graphql/resolvers/index.js";
import { typeDefs } from "./graphql/schema.js";
import { startScheduler } from "./services/scheduler.js";
import { webManifest } from "./services/branding.js";
import { getInstitution } from "./services/institution.js";
import { adoptLegacyFiles } from "./services/storage/adopt.js";
import { ebookUploads } from "./services/ebooks/upload.js";
import { importRoutes } from "./services/imports/routes.js";
import { recoverImports, startImportHousekeeping } from "./services/imports/run.js";
import { ChangeSet, closeStreams, eventsRoute, publish } from "./services/live.js";
import { sessionViewer } from "./services/session.js";
import { startRemoteCopier } from "./services/storage/remote.js";
import { fileRoute } from "./services/storage/serve.js";

const clientIp = (req: Request): string => ipKeyGenerator(req.ip ?? "unknown");

/**
 * Signed-in callers are limited per session, not per address: a lab full of
 * students behind one NAT would otherwise share a single quota.
 */
const sessionOrIpKey = (req: Request): string => {
  const token = tokenFromRequest(req);
  return token ? createHash("sha256").update(token).digest("hex") : clientIp(req);
};

/** Generous: catches runaway loops and abuse, not a busy dashboard. */
const globalLimiter = rateLimit({
  windowMs: 60_000,
  limit: 300,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: sessionOrIpKey,
});

/**
 * Whether a request comes from a page this server itself served. Browsers send
 * Origin on every POST, same-origin ones included, and a school reaches the
 * server by its name or by its LAN address. Behind nginx the page and the API
 * share one origin either way, so no list has to name every address.
 * (nginx passes the Host header as the browser sent it, port included, and
 * X-Forwarded-Proto, which `trust proxy` turns into req.protocol.)
 */
function isSameOrigin(req: Request, origin: string): boolean {
  const host = req.get("host");
  return host !== undefined && origin === `${req.protocol}://${host}`;
}

/**
 * The storage folder is a host directory mounted into the container. If its
 * owner is wrong, say so at boot rather than on the first upload.
 */
async function checkStorage(): Promise<void> {
  try {
    await mkdir(config.storageRoot, { recursive: true });
    await access(config.storageRoot, fsConstants.W_OK);
  } catch (err) {
    throw new Error(
      `storage folder ${config.storageRoot} is not writable (${(err as Error).message}). ` +
        "In the appliance it must be owned by uid 1001.",
    );
  }
}

/**
 * Who is acting, with their role as their account has it now (kept in
 * res.locals.viewer for the GraphQL context), for the audit log; and what they
 * change, for the live updates. GraphQL requests publish their changes once
 * the resolvers are done (the plugin below), so any transaction has committed
 * and a screen that refetches at once sees the change. Other routes publish
 * when the response is done.
 */
const requestScope: RequestHandler = async (req, res, next) => {
  let viewer: Viewer | null;
  try {
    viewer = await sessionViewer(db, req);
  } catch (err) {
    next(err);
    return;
  }
  res.locals.viewer = viewer;
  const changes = new ChangeSet();
  res.locals.changes = changes;
  res.once("close", () => publish(changes));
  auditContext.run({ userId: viewer?.userId ?? null, changes }, next);
};

/** Outcomes a user can cause and act on; anything else gets logged. */
const EXPECTED_ERRORS = new Set(["BAD_USER_INPUT", "UNAUTHENTICATED", "FORBIDDEN", "TOO_MANY_REQUESTS"]);

async function main(): Promise<void> {
  await checkStorage();
  await adoptLegacyFiles(db);
  await recoverImports(db);
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(cookieParser());

  app.get("/", (_req, res) => {
    res.type("text/plain").send("Libroware API. GraphQL endpoint: /graphql");
  });

  app.get("/health", async (_req, res) => {
    try {
      await db.$queryRaw`SELECT 1`;
      res.json({ status: "ok" });
    } catch {
      res.status(503).json({ status: "database unavailable" });
    }
  });

  // Covers, photos and the logo, from whichever storage driver holds each.
  app.get("/files/:id", fileRoute(db));

  // Built from the institution's settings, so the installed app has its name and logo.
  app.get("/manifest.webmanifest", async (_req, res, next) => {
    try {
      res
        .type("application/manifest+json")
        .set("Cache-Control", "no-cache")
        .send(JSON.stringify(webManifest(await getInstitution(db))));
    } catch (err) {
      next(err);
    }
  });

  const server = new ApolloServer<Ctx>({
    typeDefs,
    resolvers,
    plugins: [
      {
        // Live updates (services/live.ts). A query's own writes, bookkeeping
        // such as marking loans overdue, are not announced. A mutation's are,
        // as soon as its resolvers are done: even if the caller has hung up.
        async requestDidStart() {
          return {
            async didResolveOperation({ operation }) {
              if (operation?.operation !== "mutation") auditContext.getStore()?.changes?.mute();
            },
            async willSendResponse() {
              const changes = auditContext.getStore()?.changes;
              if (changes) publish(changes);
            },
          };
        },
      },
    ],
    formatError: (formatted, error) => {
      const code = formatted.extensions?.code;
      // Expected outcomes (bad input, not signed in) are not worth a log line.
      if (!EXPECTED_ERRORS.has(String(code))) {
        console.error("[graphql]", error);
      }
      return formatted;
    },
  });
  await server.start();

  const apiCors = cors((req, callback) => {
    // No Origin header: curl, health checks, server-to-server.
    const origin = req.headers.origin;
    const allowed =
      !origin || config.allowedOrigins.includes(origin) || isSameOrigin(req as Request, origin);
    if (!allowed) return callback(new Error(`CORS: origin '${origin}' not allowed`));
    callback(null, {
      origin: true,
      credentials: true,
      allowedHeaders: ["Content-Type", "Authorization", "apollo-require-preflight"],
      methods: ["GET", "POST", "OPTIONS"],
      maxAge: 86_400,
    });
  });

  // E-book files, streamed to disk (the web app calls /api/uploads/...).
  app.use("/uploads", apiCors, globalLimiter, requestScope, ebookUploads(db));

  // The import centre's files: lists in, reports and first passwords out (/api/imports/...).
  app.use("/imports", apiCors, globalLimiter, requestScope, importRoutes(db));

  // Live updates: one stream per open tab (the web app calls /api/events).
  app.get("/events", apiCors, globalLimiter, eventsRoute(db));

  app.use(
    "/graphql",
    apiCors,
    express.json({ limit: "50mb" }),
    globalLimiter,
    requestScope,
    expressMiddleware(server, {
      context: async ({ req, res }): Promise<Ctx> => {
        const viewer = res.locals.viewer as Viewer | null;
        return {
          prisma: db,
          userId: viewer?.userId ?? null,
          role: viewer?.role ?? null,
          res,
          ip: clientIp(req),
        };
      },
    }),
  );

  const httpServer = app.listen(config.port, "0.0.0.0", () => {
    console.log(`[api] listening on :${config.port} (${config.env}), GraphQL at /graphql`);
  });
  // Node gives a request 5 minutes to arrive whole. A ZIP of e-books (up to
  // 4 GB) over a school's Wi-Fi takes longer; slow headers are still cut off
  // by headersTimeout.
  httpServer.requestTimeout = 2 * 60 * 60 * 1000;

  startScheduler(db);
  startRemoteCopier(db);
  startImportHousekeeping(db);

  const shutdown = (signal: string) => {
    console.log(`[api] ${signal} received, shutting down`);
    closeStreams();
    httpServer.close(() => {
      void server.stop().finally(() => disconnectDb().finally(() => process.exit(0)));
    });
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err: unknown) => {
  console.error("[api] failed to start:", err);
  process.exit(1);
});
