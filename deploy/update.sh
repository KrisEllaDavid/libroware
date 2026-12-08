#!/usr/bin/env bash
# Updates an installation to the release this script came in.
#
#   sudo ./deploy/update.sh                run from the NEW release's unpacked folder
#
# Options: --install-dir DIR (default /opt/libroware)  --skip-backup  --yes
#
# Takes a backup, replaces the compose file and scripts (the settings in .env
# are kept), loads or pulls the new images and restarts. Database migrations
# apply by themselves when the API starts.
#
# An installation made from a git checkout with --build is updated from that
# checkout after `git pull`: the images are rebuilt instead.

source "$(dirname "$0")/lib.sh"

usage() { sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

SKIP_BACKUP=0
# A --build installation lives in the checkout itself.
[ -f "$BUNDLE_DIR/.env" ] && set_install_dir "$BUNDLE_DIR"
while [ $# -gt 0 ]; do
  case $1 in
    --install-dir) set_install_dir "$2"; shift 2 ;;
    --skip-backup) SKIP_BACKUP=1; shift ;;
    --yes) ASSUME_YES=1; shift ;;
    -h | --help) usage ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done

need_root
need_docker
need_installed

OLD=$(env_get LIBROWARE_VERSION)
if [[ $(env_get COMPOSE_FILE) == *docker-compose.build.yml* ]]; then
  BUILD=1
  NEW=$(sed -nE 's/^  "version": "([^"]+)".*/\1/p' "$INSTALL_DIR/backend/package.json" | head -n 1)-local
else
  BUILD=0
  [ -f "$BUNDLE_DIR/VERSION" ] || die "no VERSION file next to this script: run it from an unpacked release."
  NEW=$(cat "$BUNDLE_DIR/VERSION")
fi

printf '\n%sLibroware %s → %s%s\n' "$B" "$OLD" "$NEW" "$N"
confirm "Update now? The library is unavailable for a minute or two." || die "cancelled, nothing changed."

if [ $SKIP_BACKUP = 0 ]; then
  step "Backup before updating"
  "$(dirname "$0")/backup.sh" --install-dir "$INSTALL_DIR" --label "pre-update-$OLD" \
    || die "the backup failed, so nothing was changed. (--skip-backup to update anyway.)"
  PRE_UPDATE=$(cat "$(env_get DATA_DIR)/backups/.last")
fi

if [ "$INSTALL_DIR" != "$BUNDLE_DIR" ]; then
  step "Files"
  cp -R "$BUNDLE_DIR/docker-compose.yml" "$BUNDLE_DIR/deploy" "$BUNDLE_DIR/VERSION" "$INSTALL_DIR/"
  [ -f "$BUNDLE_DIR/.env.example" ] && cp "$BUNDLE_DIR/.env.example" "$INSTALL_DIR/"
  chmod +x "$INSTALL_DIR"/deploy/*.sh
  ok "compose file and scripts replaced; settings kept"
fi

step "Images"
env_set LIBROWARE_VERSION "$NEW"
if [ $BUILD = 1 ]; then
  compose build
elif [ -f "$BUNDLE_DIR/images.tar.gz" ]; then
  docker load -i "$BUNDLE_DIR/images.tar.gz"
else
  compose --profile letsencrypt pull
fi

step "Restarting (database migrations run now)"
if ! compose up -d --remove-orphans --wait --wait-timeout 600; then
  compose logs --tail 60 api >&2 || true
  warn "Version $NEW did not start (log above). To go back to $OLD:"
  warn "  1. set LIBROWARE_VERSION=$OLD in $ENV_FILE"
  [ -n "${PRE_UPDATE:-}" ] && warn "  2. sudo $INSTALL_DIR/deploy/restore.sh $PRE_UPDATE"
  exit 1
fi
ok "now on $NEW: $(site_url)"
[ -n "${PRE_UPDATE:-}" ] && info "Backup from before the update: $PRE_UPDATE"
info "Old images can be removed with: docker image prune"
