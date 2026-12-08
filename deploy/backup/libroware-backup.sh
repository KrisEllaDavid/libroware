#!/bin/sh
# Backups, run inside the `backup` container (the postgres image, so pg_dump
# always matches the database server).
#
#   libroware-backup.sh schedule        stay up; back up every day at BACKUP_TIME
#   libroware-backup.sh now [LABEL]     one backup now (deploy/backup.sh calls this)
#
# Each backup is a folder under /backups named after its date and time:
#   db.dump           pg_dump, custom format (deploy/restore.sh reads it)
#   storage.tar.gz    the uploaded files
#   manifest          version and date
# It is written as NAME.partial and renamed when complete, so a folder without
# that suffix is always a whole backup.

set -eu
umask 077   # dumps hold password hashes

BACKUPS=/backups
BACKUP_TIME=${BACKUP_TIME:-02:30}
BACKUP_KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}

log() { echo "backup: $*"; }

backup_now() {
  label=${1:-}
  name=$(date +%Y-%m-%d_%H%M%S)${label:+-$label}
  tmp="$BACKUPS/$name.partial"
  mkdir -p "$tmp" || return 1

  # Explicit checks: this runs as an `if` condition, where `set -e` is off.
  pg_dump --format=custom --file="$tmp/db.dump" || { log "pg_dump failed"; return 1; }
  tar -C /storage -czf "$tmp/storage.tar.gz" . || { log "archiving storage failed"; return 1; }
  {
    echo "version=${LIBROWARE_VERSION:-unknown}"
    echo "created=$(date -Iseconds)"
  } > "$tmp/manifest" || return 1

  mv "$tmp" "$BACKUPS/$name" || return 1
  log "wrote $name ($(du -sh "$BACKUPS/$name" | cut -f1))"
  echo "$name" > "$BACKUPS/.last"
}

prune() {
  # Whole backups older than the retention, and leftovers of interrupted ones.
  find "$BACKUPS" -mindepth 1 -maxdepth 1 -type d -name '20*' ! -name '*.partial' \
    -mtime +"$BACKUP_KEEP_DAYS" -print -exec rm -rf {} + | sed 's|^|backup: removed old |'
  find "$BACKUPS" -mindepth 1 -maxdepth 1 -type d -name '*.partial' -mtime +0 -exec rm -rf {} +
}

schedule() {
  log "daily at $BACKUP_TIME ($(date +%Z)), keeping $BACKUP_KEEP_DAYS days, into $BACKUPS"
  done_on=""
  while :; do
    today=$(date +%Y-%m-%d)
    if [ "$(date +%H:%M)" = "$BACKUP_TIME" ] && [ "$done_on" != "$today" ]; then
      done_on=$today
      if backup_now; then prune; else log "FAILED, will try again tomorrow" >&2; fi
    fi
    sleep 20
  done
}

case "${1:-schedule}" in
  schedule) schedule ;;
  now) backup_now "${2:-}" ;;
  *) echo "usage: $0 schedule | now [LABEL]" >&2; exit 2 ;;
esac
