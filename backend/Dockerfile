# Libroware API.
#
# Debian slim, not Alpine: Prisma ships its query engine per libc, and the musl
# builds are a recurring source of "query engine not found" at runtime.

# ── Stage 1: build ───────────────────────────────────────────────────────────
FROM node:24-bookworm-slim AS builder
WORKDIR /app

# openssl is required by Prisma's query engine.
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

# The schema comes before `npm ci`: the postinstall step generates the Prisma client from it.
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
# Type errors fail the image build instead of shipping.
RUN npm run build


# ── Stage 2: runtime ─────────────────────────────────────────────────────────
FROM node:24-bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl curl \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production

# `prisma` is a runtime dependency on purpose: the container applies migrations
# at start-up, and the postinstall step regenerates the client here.
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist

# Non-root. /app/data is the future file-storage mount point (Phase 3); it is
# created and owned here because Docker creates missing mount targets as root.
RUN groupadd --system --gid 1001 app \
    && useradd --system --uid 1001 --gid app app \
    && mkdir -p /app/data \
    && chown -R app:app /app/data
USER app

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
    CMD curl -fsS "http://localhost:${PORT:-4000}/health" || exit 1

# Committed migrations only; `migrate deploy` never prompts, so it is safe on boot.
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && node dist/index.js"]
