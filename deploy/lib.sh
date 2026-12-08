# shellcheck shell=bash
# Shared by the deploy scripts. Sourced, not run.
#
# BUNDLE_DIR is the folder these scripts came in (a release bundle or a git
# checkout); INSTALL_DIR is where the appliance lives (default /opt/libroware).

set -euo pipefail

BUNDLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALL_DIR="${INSTALL_DIR:-/opt/libroware}"
ENV_FILE="$INSTALL_DIR/.env"
STORAGE_UID=1001   # the API image's non-root user

set_install_dir() {
  INSTALL_DIR=$(realpath -m "$1")
  ENV_FILE="$INSTALL_DIR/.env"
}

if [ -t 1 ]; then
  B=$'\033[1m' G=$'\033[32m' Y=$'\033[33m' R=$'\033[31m' N=$'\033[0m'
else
  B="" G="" Y="" R="" N=""
fi

step() { printf '\n%s── %s%s\n' "$B" "$*" "$N"; }
ok()   { printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
info() { printf '  %s\n' "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*" >&2; }
die()  { printf '\n%serror:%s %s\n' "$R" "$N" "$*" >&2; exit 1; }

need_root() {
  [ "$(id -u)" -eq 0 ] || die "run this as root: sudo $0 $*"
}

need_docker() {
  command -v docker >/dev/null 2>&1 \
    || die "Docker is not installed. Install Docker Engine 24+ with the Compose plugin, then run this again."
  docker info >/dev/null 2>&1 \
    || die "Docker is installed but not running (try: systemctl start docker)."
  docker compose version >/dev/null 2>&1 \
    || die "the Docker Compose plugin is missing ('docker compose'; the old 'docker-compose' is not enough)."
}

need_installed() {
  [ -f "$ENV_FILE" ] || die "no installation in $INSTALL_DIR (no .env). Run deploy/install.sh first, or pass --install-dir."
}

# Runs docker compose in the install folder, so it reads .env (including
# COMPOSE_FILE and COMPOSE_PROFILES) from there.
compose() { (cd "$INSTALL_DIR" && docker compose "$@"); }

# env_get KEY: a value from .env ("" when absent).
env_get() {
  [ -f "$ENV_FILE" ] || { echo ""; return; }
  local line
  line=$(grep -E "^$1=" "$ENV_FILE" | tail -n 1 || true)
  line=${line#*=}
  line=${line#\"}; line=${line%\"}
  printf '%s' "$line"
}

# env_set KEY VALUE: replaces the line in .env, or appends it.
env_set() {
  local key=$1 value=$2 tmp
  tmp=$(mktemp "$INSTALL_DIR/.env.XXXXXX")
  if grep -qE "^$key=" "$ENV_FILE"; then
    KEY="$key" VALUE="$value" awk 'BEGIN { k = ENVIRON["KEY"] "=" }
      index($0, k) == 1 { print k ENVIRON["VALUE"]; next } { print }' "$ENV_FILE" > "$tmp"
  else
    cat "$ENV_FILE" > "$tmp"
    printf '%s=%s\n' "$key" "$value" >> "$tmp"
  fi
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
}

# rand_hex BYTES
rand_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

# A code people can read aloud: no 0/O, 1/I/L.
setup_code() {
  local raw
  raw=$(head -c 512 /dev/urandom | LC_ALL=C tr -dc 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' | head -c 8)
  printf '%s-%s' "${raw:0:4}" "${raw:4:4}"
}

is_ipv4() { [[ $1 =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; }

# ask VAR "Question" DEFAULT: prompts unless ASSUME_YES is set, then keeps the default.
ask() {
  local __var=$1 question=$2 default=${3:-} answer
  if [ "${ASSUME_YES:-0}" = 1 ]; then
    printf -v "$__var" '%s' "$default"
    return
  fi
  read -r -p "  $question${default:+ [$default]}: " answer
  printf -v "$__var" '%s' "${answer:-$default}"
}

confirm() {
  [ "${ASSUME_YES:-0}" = 1 ] && return 0
  local answer
  read -r -p "  $1 [y/N] " answer
  [[ $answer =~ ^[YyOo] ]]
}

# Brings the stack up and waits until every service is running and healthy.
up_and_wait() {
  if ! compose up -d --remove-orphans --wait --wait-timeout "${1:-300}"; then
    compose ps -a >&2 || true
    compose logs --tail 40 api web >&2 || true
    die "the services did not become healthy (logs above)."
  fi
}

# The address people should type, for messages.
site_url() {
  local name tls https_port http_port
  name=$(env_get SERVER_NAME); tls=$(env_get TLS_MODE)
  https_port=$(env_get HTTPS_PORT); http_port=$(env_get HTTP_PORT)
  if [ "$tls" = off ]; then
    printf 'http://%s%s' "$name" "$([ "${http_port:-80}" = 80 ] || printf ':%s' "$http_port")"
  else
    printf 'https://%s%s' "$name" "$([ "${https_port:-443}" = 443 ] || printf ':%s' "$https_port")"
  fi
}
