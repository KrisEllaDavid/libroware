#!/usr/bin/env bash
# Makes a release bundle from this checkout. CI runs it; it works locally too.
#
#   deploy/bundle.sh VERSION [--offline] [--registry REGISTRY] [--out DIR]
#
# The images REGISTRY/libroware-api:VERSION and REGISTRY/libroware-web:VERSION
# must exist locally, built with
#   LIBROWARE_VERSION=... LIBROWARE_REGISTRY=... \
#     docker compose -f docker-compose.yml -f docker-compose.build.yml build
# or pulled.
#
# Writes OUT/libroware-VERSION.tar.gz, which pulls its images at install, and
# with --offline OUT/libroware-VERSION-offline.tar.gz, which carries every image
# and installs on a machine with no internet at all.

set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

usage() { sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

VERSION="" OFFLINE=0 REGISTRY="ghcr.io/kriselladavid" OUT="$ROOT/dist"
while [ $# -gt 0 ]; do
  case $1 in
    --offline) OFFLINE=1; shift ;;
    --registry) REGISTRY=$2; shift 2 ;;
    --out) OUT=$2; shift 2 ;;
    -h | --help) usage ;;
    -*) echo "unknown option $1" >&2; exit 2 ;;
    *) VERSION=$1; shift ;;
  esac
done
[ -n "$VERSION" ] || usage 2

name="libroware-$VERSION"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
dir="$stage/$name"
mkdir -p "$dir" "$OUT"

cp "$ROOT/docker-compose.yml" "$dir/"
cp -R "$ROOT/deploy" "$dir/"
rm -f "$dir/deploy/bundle.sh"
echo "$VERSION" > "$dir/VERSION"
sed "s|^LIBROWARE_REGISTRY=.*|LIBROWARE_REGISTRY=$REGISTRY|" "$ROOT/.env.example" > "$dir/.env.example"
chmod +x "$dir"/deploy/*.sh

suffix=""
if [ $OFFLINE = 1 ]; then
  suffix="-offline"
  images=$(cd "$ROOT" && env -u COMPOSE_FILE -u COMPOSE_PROFILES \
    LIBROWARE_VERSION="$VERSION" LIBROWARE_REGISTRY="$REGISTRY" POSTGRES_PASSWORD=x JWT_SECRET=x \
    docker compose -f docker-compose.yml --profile letsencrypt config --images | sort -u)
  for image in $images; do
    docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
  done
  echo "saving: $(printf "%s " $images)"
  # shellcheck disable=SC2086
  docker save $images | gzip -1 > "$dir/images.tar.gz"
fi

tar -C "$stage" -czf "$OUT/$name$suffix.tar.gz" "$name"
echo "$OUT/$name$suffix.tar.gz ($(du -h "$OUT/$name$suffix.tar.gz" | cut -f1))"
