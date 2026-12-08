#!/usr/bin/env bash
# Backups. One runs every night by itself (BACKUP_TIME in .env); this takes
# one now, or lists them.
#
#   sudo deploy/backup.sh                  back up now
#   sudo deploy/backup.sh --label NAME     ...with a name added (update.sh uses pre-update-VERSION)
#   sudo deploy/backup.sh list
#
# Options: --install-dir DIR
#
# Backups are folders in DATA_DIR/backups. Copy them off this machine as well:
# a backup on the same disk does not survive that disk.

source "$(dirname "$0")/lib.sh"

usage() { sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

COMMAND=now LABEL=""
while [ $# -gt 0 ]; do
  case $1 in
    list) COMMAND=list; shift ;;
    --label) LABEL=$2; shift 2 ;;
    --install-dir) set_install_dir "$2"; shift 2 ;;
    -h | --help) usage ;;
    *) die "unknown argument $1 (see --help)" ;;
  esac
done
[[ $LABEL =~ ^[A-Za-z0-9._-]*$ ]] || die "a label may only use letters, digits, '.', '_' and '-'"

need_root
need_docker
need_installed

BACKUPS="$(env_get DATA_DIR)/backups"

if [ "$COMMAND" = list ]; then
  found=0
  for dir in "$BACKUPS"/20*; do
    [ -d "$dir" ] || continue
    case $dir in *.partial) continue ;; esac
    found=1
    printf '  %-48s %s\n' "$(basename "$dir")" "$(du -sh "$dir" | cut -f1)"
  done
  [ $found = 1 ] || info "no backups yet in $BACKUPS"
  exit 0
fi

step "Backing up"
if [ -n "$(compose ps --status running -q backup 2>/dev/null)" ]; then
  compose exec -T backup /bin/sh /usr/local/bin/libroware-backup.sh now "$LABEL" | sed 's/^/  /'
else
  # The stack is stopped: run the job on its own (it starts the database).
  compose run --rm backup now "$LABEL" | sed 's/^/  /'
fi
name=$(cat "$BACKUPS/.last")
ok "$BACKUPS/$name"
