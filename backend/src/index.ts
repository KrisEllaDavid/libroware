/**
 * API wiring.
 *
 * Middleware order matters in two places:
 *  · `trust proxy` is set before anything reads `req.ip`: in production nginx
 *    sits in front, and without it every client looks like the proxy (one
 *    shared rate-limit bucket for the whole campus).
 *  · the body is parsed before the login limiter, which keys on the email
 *    being tried.
 */

import { createHash } from "node:crypto";
import { ApolloServer } from "@apollo/server";
import { expressMiddleware } from "@as-integrations/express4";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { tokenFromRequest, verifySessionToken } from "./auth.js";
import { config } from "./config.js";
import { auditContext, db, disconnectDb } from "./db.js";
import type { Ctx } from "./graphql/context.js";
import { resolvers } from "./graphql/resolvers/index.js";
import { typeDefs } from "./graphql/schema.js";
import { startScheduler } from "./services/scheduler.js";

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

/** Per address AND account tried, so guessing one password cannot lock out a whole lab. */
const authLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => {
    const body = req.body as { variables?: { input?: { email?: unknown } } } | undefined;
    const email = body?.variables?.input?.email;
    return `${clientIp(req)}:${typeof email === "string" ? email.toLowerCase() : ""}`;
  },
  message: { errors: [{ message: "Too many attempts, please try again later." }] },
});

const AUTH_OPERATIONS = new Set(["login", "signup"]);

async function main(): Promise<void> {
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

  const server = new ApolloServer<Ctx>({
    typeDefs,
    resolvers,
    formatError: (formatted, error) => {
      const code = formatted.extensions?.code;
      // Expected outcomes (bad input, not signed in) are not worth a log line.
      if (code !== "BAD_USER_INPUT" && code !== "UNAUTHENTICATED" && code !== "FORBIDDEN") {
        console.error("[graphql]", error);
      }
      return formatted;
    },
  });
  await server.start();

  app.use(
    "/graphql",
    cors({
      // No Origin header: same-origin requests through nginx, curl, health checks.
      origin: (origin, callback) => {
        if (!origin || config.allowedOrigins.includes(origin)) return callback(null, true);
        callback(new Error(`CORS: origin '${origin}' not allowed`));
      },
      credentials: true,
      allowedHeaders: ["Content-Type", "Authorization", "apollo-require-preflight"],
      methods: ["GET", "POST", "OPTIONS"],
      maxAge: 86_400,
    }),
    express.json({ limit: "50mb" }),
    globalLimiter,
    (req, res, next) => {
      const operation = (req.body as { operationName?: unknown } | undefined)?.operationName;
      if (typeof operation === "string" && AUTH_OPERATIONS.has(operation.toLowerCase())) {
        authLimiter(req, res, next);
        return;
      }
      next();
    },
    // Records the acting user for the audit log on every write in this request.
    (req, _res, next) => {
      const viewer = verifySessionToken(tokenFromRequest(req));
      auditContext.run({ userId: viewer?.userId ?? null }, next);
    },
    expressMiddleware(server, {
      context: async ({ req, res }): Promise<Ctx> => {
        const viewer = verifySessionToken(tokenFromRequest(req));
        return { prisma: db, userId: viewer?.userId ?? null, role: viewer?.role ?? null, res };
      },
    }),
  );

  const httpServer = app.listen(config.port, "0.0.0.0", () => {
    console.log(`[api] listening on :${config.port} (${config.env}), GraphQL at /graphql`);
  });

  startScheduler(db);

  const shutdown = (signal: string) => {
    console.log(`[api] ${signal} received, shutting down`);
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
