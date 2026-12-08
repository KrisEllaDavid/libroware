#!/usr/bin/env bash
# Puts a backup back: the database and the uploaded files, replacing what is
# there now.
#
#   sudo deploy/restore.sh                   list the backups
#   sudo deploy/restore.sh NAME              restore DATA_DIR/backups/NAME
#   sudo deploy/restore.sh /path/to/NAME     restore a backup folder copied from elsewhere
#
# Options: --install-dir DIR  --yes (no confirmation)
#
# The current state is backed up first (label pre-restore), so a mistaken
# restore can itself be undone. The replaced upload folder is kept next to the
# new one until you delete it.

source "$(dirname "$0")/lib.sh"

usage() { sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

TARGET=""
while [ $# -gt 0 ]; do
  case $1 in
    --install-dir) set_install_dir "$2"; shift 2 ;;
    --yes) ASSUME_YES=1; shift ;;
    -h | --help) usage ;;
    -*) die "unknown option $1 (see --help)" ;;
    *) TARGET=$1; shift ;;
  esac
done

need_root
need_docker
need_installed

DATA_DIR=$(env_get DATA_DIR)
BACKUPS="$DATA_DIR/backups"

if [ -z "$TARGET" ]; then
  info "Backups in $BACKUPS:"
  "$(dirname "$0")/backup.sh" --install-dir "$INSTALL_DIR" list
  info ""
  info "Restore one with: sudo $0 NAME"
  exit 0
fi

if [ -d "$TARGET" ]; then SOURCE=$(realpath "$TARGET"); else SOURCE="$BACKUPS/$TARGET"; fi
[ -f "$SOURCE/db.dump" ] && [ -f "$SOURCE/storage.tar.gz" ] \
  || die "$SOURCE is not a complete backup (needs db.dump and storage.tar.gz)."

step "Restoring $(basename "$SOURCE")"
[ -f "$SOURCE/manifest" ] && sed 's/^/  /' "$SOURCE/manifest"
backup_version=$(sed -n 's/^version=//p' "$SOURCE/manifest" 2>/dev/null || true)
current_version=$(env_get LIBROWARE_VERSION)
if [ -n "$backup_version" ] && [ "$backup_version" != "$current_version" ]; then
  warn "This backup was made by version $backup_version; $current_version is installed."
  warn "An older backup is upgraded when the API starts. A newer one needs that version installed first."
fi
warn "Everything currently in Libroware is replaced by this backup."
if [ "${ASSUME_YES:-0}" != 1 ]; then
  read -r -p "  Type RESTORE to continue: " answer
  [ "$answer" = RESTORE ] || die "cancelled, nothing changed."
fi

step "Backing up the current state first"
if ! "$(dirname "$0")/backup.sh" --install-dir "$INSTALL_DIR" --label pre-restore; then
  warn "could not back up the current state."
  confirm "Restore anyway?" || die "cancelled, nothing changed."
fi

step "Stopping the app"
compose rm -sf web api backup >/dev/null
compose up -d --wait db

step "Database"
compose exec -T db psql -q -v ON_ERROR_STOP=1 -U libroware -d postgres \
  -c 'DROP DATABASE IF EXISTS libroware WITH (FORCE);' -c 'CREATE DATABASE libroware;'
compose exec -T db pg_restore -U libroware -d libroware --no-owner --exit-on-error < "$SOURCE/db.dump"
ok "database restored"

step "Uploaded files"
incoming="$DATA_DIR/storage.restoring"
rm -rf "$incoming"
install -d -m 750 -o "$STORAGE_UID" -g "$STORAGE_UID" "$incoming"
tar -xzf "$SOURCE/storage.tar.gz" -C "$incoming"
chown -R "$STORAGE_UID:$STORAGE_UID" "$incoming"
replaced="$DATA_DIR/storage.before-restore-$(date +%Y%m%d-%H%M%S)"
mv "$DATA_DIR/storage" "$replaced"
mv "$incoming" "$DATA_DIR/storage"
ok "files restored (the previous ones are in $replaced)"

step "Starting"
up_and_wait 600
ok "restored; open $(site_url)"
info "When all is well, delete $replaced"
