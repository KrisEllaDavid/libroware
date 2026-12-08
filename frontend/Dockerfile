# Libroware web front.
#
# Builds the app, then serves it from nginx, which also proxies the API so the
# browser only ever talks to one origin: relative paths, no CORS preflight, no
# per-site base URL baked into the bundle. One image serves every institution.

# ── Stage 1: build ───────────────────────────────────────────────────────────
FROM node:24-bookworm-slim AS builder
WORKDIR /app

# electron and electron-builder are dev dependencies for the desktop build;
# the web image never runs them, so skip the ~100 MB binary download.
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY index.html vite.config.ts tsconfig.json tsconfig.node.json tailwind.config.js ./
COPY public ./public
COPY src ./src

# tsc runs first (npm run build), so a type error fails the image instead of shipping.
RUN npm run build


# ── Stage 2: serve ───────────────────────────────────────────────────────────
FROM nginx:1.30-alpine AS runtime

# openssl makes the stand-in certificate when none has been installed yet.
RUN apk add --no-cache openssl

# Replace the default server rather than adding to it, so no stray listener
# serves the nginx welcome page.
RUN rm -f /etc/nginx/conf.d/default.conf
COPY nginx/ /etc/nginx/libroware/
# The stock entrypoint runs /docker-entrypoint.d/*.sh before starting nginx.
RUN mv /etc/nginx/libroware/40-libroware.sh /docker-entrypoint.d/ \
    && chmod +x /docker-entrypoint.d/40-libroware.sh \
    && mv /etc/nginx/libroware/types.conf /etc/nginx/conf.d/00-types.conf

COPY --from=builder /app/dist /usr/share/nginx/html

# off | self-signed | letsencrypt | own. Anything but "off" serves HTTPS on
# 443 and redirects port 80 to it.
ENV TLS_MODE=self-signed \
    SERVER_NAME=localhost \
    HTTPS_PORT=443 \
    CERT_DIR=/etc/libroware/certs

EXPOSE 80 443

# 127.0.0.1, not localhost: nginx listens on IPv4, and localhost inside the
# container resolves to ::1 first, which would mark a healthy container sick.
# /health is answered by nginx on port 80 in every mode, so the check does not
# depend on the certificate.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1/nginx-health || exit 1
