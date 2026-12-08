#!/usr/bin/env bash
# Installs Libroware on this machine: a Linux VM with Docker, on the school's LAN.
#
#   sudo ./deploy/install.sh            asks a few questions
#
# Options (any question answered here is not asked):
#   --server-name NAME   the name or address people type (library.univ-x.cm)
#   --tls MODE           letsencrypt | manual | own | self-signed | off
#   --data-dir DIR       data, uploads, backups, certificate (default /srv/libroware)
#   --install-dir DIR    settings and scripts (default /opt/libroware)
#   --http-port N --https-port N   (defaults 80 and 443)
#   --timezone TZ        (default: this machine's)
#   --admin-email EMAIL  first administrator; skipped when absent with --yes
#   --build              build the images from this checkout instead of pulling
#   --yes                take defaults for anything not given; no questions
#
# Run it from an unpacked release bundle (images.tar.gz inside means no
# internet is needed) or from a git checkout with --build.

source "$(dirname "$0")/lib.sh"

usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

SERVER_NAME="" TLS="" DATA_DIR="" HTTP_PORT="" HTTPS_PORT="" TIMEZONE="" ADMIN_EMAIL="" BUILD=0
while [ $# -gt 0 ]; do
  case $1 in
    --server-name) SERVER_NAME=$2; shift 2 ;;
    --tls) TLS=$2; shift 2 ;;
    --data-dir) DATA_DIR=$2; shift 2 ;;
    --install-dir) set_install_dir "$2"; shift 2 ;;
    --http-port) HTTP_PORT=$2; shift 2 ;;
    --https-port) HTTPS_PORT=$2; shift 2 ;;
    --timezone) TIMEZONE=$2; shift 2 ;;
    --admin-email) ADMIN_EMAIL=$2; shift 2 ;;
    --build) BUILD=1; shift ;;
    --yes) ASSUME_YES=1; shift ;;
    -h | --help) usage ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done

need_root
need_docker

# A build installs in place: the checkout is the install folder.
[ $BUILD = 1 ] && set_install_dir "$BUNDLE_DIR"
[ -f "$ENV_FILE" ] && die "Libroware is already installed in $INSTALL_DIR. To upgrade, run deploy/update.sh from the new release."

if [ $BUILD = 1 ]; then
  VERSION=$(sed -nE 's/^  "version": "([^"]+)".*/\1/p' "$BUNDLE_DIR/backend/package.json" | head -n 1)
  VERSION="${VERSION:-dev}-local"
else
  [ -f "$BUNDLE_DIR/VERSION" ] || die "no VERSION file: run this from a release bundle, or from a git checkout with --build."
  VERSION=$(cat "$BUNDLE_DIR/VERSION")
fi

printf '\n%sLibroware %s%s\n' "$B" "$VERSION" "$N"

# ── Questions ────────────────────────────────────────────────────────────────
step "Settings"
lan_ip=$( (hostname -I 2>/dev/null || true) | awk '{print $1}')
info "The name people type to reach the library, e.g. library.univ-x.cm."
info "Your DNS must point it at this machine${lan_ip:+ ($lan_ip)}. An address works too,"
info "but phones only install the app from a name with a trusted certificate."
[ -n "$SERVER_NAME" ] || ask SERVER_NAME "Server name" "${lan_ip:-localhost}"
[ -n "$SERVER_NAME" ] || die "a server name is required"

if [ -z "$TLS" ]; then
  if is_ipv4 "$SERVER_NAME" || [ "$SERVER_NAME" = localhost ]; then
    default_tls=self-signed
  else
    default_tls=letsencrypt
  fi
  if [ "${ASSUME_YES:-0}" = 1 ]; then
    TLS=$default_tls
  else
    info ""
    info "HTTPS certificate:"
    info "  letsencrypt  Let's Encrypt through your DNS provider's API (recommended; renews itself)"
    info "  manual       Let's Encrypt with a TXT record you add by hand (renew by hand)"
    info "  own          a certificate you already have (PEM files)"
    info "  self-signed  testing only: browsers warn, phones cannot install the app"
    info "  off          plain HTTP, testing only"
    ask TLS "Certificate" "$default_tls"
  fi
fi
case $TLS in letsencrypt | manual | own | self-signed | off) ;; *) die "unknown --tls '$TLS'" ;; esac

[ -n "$DATA_DIR" ] || ask DATA_DIR "Data folder (database, uploads, backups)" /srv/libroware
DATA_DIR=$(realpath -m "$DATA_DIR")
HTTP_PORT=${HTTP_PORT:-80}
HTTPS_PORT=${HTTPS_PORT:-443}
if [ -z "$TIMEZONE" ]; then
  TIMEZONE=$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo UTC)
fi

# ── Files ────────────────────────────────────────────────────────────────────
step "Installing into $INSTALL_DIR"
if [ "$INSTALL_DIR" != "$BUNDLE_DIR" ]; then
  install -d -m 755 "$INSTALL_DIR"
  cp -R "$BUNDLE_DIR/docker-compose.yml" "$BUNDLE_DIR/deploy" "$BUNDLE_DIR/VERSION" "$INSTALL_DIR/"
  [ -f "$BUNDLE_DIR/.env.example" ] && cp "$BUNDLE_DIR/.env.example" "$INSTALL_DIR/"
fi
chmod +x "$INSTALL_DIR"/deploy/*.sh

install -d -m 755 "$DATA_DIR"
install -d -m 700 "$DATA_DIR/db" "$DATA_DIR/backups" "$DATA_DIR/certs" "$DATA_DIR/acme"
install -d -m 750 -o "$STORAGE_UID" -g "$STORAGE_UID" "$DATA_DIR/storage"
ok "data in $DATA_DIR"

if [ $BUILD = 1 ]; then
  compose_file="docker-compose.yml:docker-compose.build.yml"
  registry="libroware"
else
  compose_file="docker-compose.yml"
  registry=$(grep -E '^LIBROWARE_REGISTRY=' "$BUNDLE_DIR/.env.example" 2>/dev/null | cut -d= -f2-)
  registry=${registry:-ghcr.io/kriselladavid}
fi

umask 077
cat > "$ENV_FILE" <<EOF
# Libroware settings, written by deploy/install.sh on $(date -I).
# Change a value, then run: docker compose up -d   (from $INSTALL_DIR)
# Keep a copy somewhere safe: without these secrets, backups cannot be restored as-is.

LIBROWARE_VERSION=$VERSION
LIBROWARE_REGISTRY=$registry
COMPOSE_FILE=$compose_file
COMPOSE_PROFILES=

SERVER_NAME=$SERVER_NAME
TLS_MODE=$([ "$TLS" = off ] && echo off || echo self-signed)
COOKIE_SECURE=$([ "$TLS" = off ] && echo false || echo true)
HTTP_PORT=$HTTP_PORT
HTTPS_PORT=$HTTPS_PORT
DATA_DIR=$DATA_DIR
TZ=$TIMEZONE

POSTGRES_PASSWORD=$(rand_hex 24)
JWT_SECRET=$(rand_hex 48)
SETUP_CODE=$(setup_code)

BACKUP_TIME=02:30
BACKUP_KEEP_DAYS=14

# Email reminders (optional; leave SMTP_HOST empty on a LAN without mail).
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
SMTP_FROM=

# Cloudinary instead of local storage for images (optional).
CLOUDINARY_URL=
EOF
chmod 600 "$ENV_FILE"
umask 022
ok "settings and secrets in $ENV_FILE"

# ── Images ───────────────────────────────────────────────────────────────────
step "Images"
if [ $BUILD = 1 ]; then
  compose build
elif [ -f "$BUNDLE_DIR/images.tar.gz" ]; then
  info "loading from the bundle (no internet needed)"
  docker load -i "$BUNDLE_DIR/images.tar.gz"
else
  compose --profile letsencrypt pull
fi
ok "images ready"

# ── Start ────────────────────────────────────────────────────────────────────
step "Starting (the first start creates the database)"
up_and_wait 300
ok "running"

# ── Certificate ──────────────────────────────────────────────────────────────
case $TLS in
  letsencrypt | manual)
    if ! "$INSTALL_DIR/deploy/cert.sh" --install-dir "$INSTALL_DIR" "$TLS"; then
      warn "no Let's Encrypt certificate yet; serving a self-signed one meanwhile."
      warn "Try again later with: sudo $INSTALL_DIR/deploy/cert.sh $TLS"
    fi
    ;;
  own)
    info "Install your certificate with:"
    info "  sudo $INSTALL_DIR/deploy/cert.sh import /path/fullchain.pem /path/privkey.pem"
    info "A self-signed one is served until then."
    ;;
esac

# ── First administrator ──────────────────────────────────────────────────────
# Until the setup wizard (next release) takes this over.
step "First administrator"
if [ -z "$ADMIN_EMAIL" ] && [ "${ASSUME_YES:-0}" != 1 ]; then
  ask ADMIN_EMAIL "Administrator's email (empty to skip)" ""
fi
first="" last=""
if [ -n "$ADMIN_EMAIL" ]; then
  ask first "First name" "Admin"
  ask last "Last name" "Libroware"
  compose exec -T api node dist/scripts/create-user.js --role ADMIN \
    --email "$ADMIN_EMAIL" --firstName "$first" --lastName "$last" | sed 's/^/  /'
else
  info "Skipped. Later: cd $INSTALL_DIR && docker compose exec api node dist/scripts/create-user.js --role ADMIN --email you@school.cm"
fi

# ── Done ─────────────────────────────────────────────────────────────────────
step "Done"
info "Open:        $B$(site_url)$N"
info "Data:        $DATA_DIR (back up this folder, or copy $DATA_DIR/backups off the machine)"
info "Settings:    $ENV_FILE"
info "Backups:     every night at $(env_get BACKUP_TIME), kept $(env_get BACKUP_KEEP_DAYS) days"
info "Certificate: sudo $INSTALL_DIR/deploy/cert.sh status"
if is_ipv4 "$SERVER_NAME"; then
  warn "With an address instead of a name, phones cannot install the app. When your DNS has"
  warn "a name for this server: sudo $INSTALL_DIR/deploy/cert.sh letsencrypt --server-name NAME"
fi
