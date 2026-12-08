#!/bin/sh
# Runs before nginx starts (the stock image runs /docker-entrypoint.d/*.sh).
#
# Picks the server configuration for TLS_MODE, and makes sure there is a
# certificate to serve: until a real one is installed (deploy/cert.sh), a
# self-signed stand-in lets the appliance start and be reached at all.
set -eu

conf_dir=/etc/nginx/libroware
target=/etc/nginx/conf.d/libroware.conf
headers="$conf_dir/headers.conf"

log() { echo "libroware: $*"; }

is_ipv4() { echo "$1" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$'; }

make_self_signed() {
  if is_ipv4 "$SERVER_NAME"; then san="IP:$SERVER_NAME"; else san="DNS:$SERVER_NAME"; fi
  openssl req -x509 -nodes -days 825 \
    -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
    -subj "/CN=$SERVER_NAME" -addext "subjectAltName=$san" \
    -keyout "$CERT_DIR/privkey.pem" -out "$CERT_DIR/fullchain.pem" 2>/dev/null
  chmod 600 "$CERT_DIR/privkey.pem"
}

cert_stamp() { cat "$CERT_DIR/fullchain.pem" "$CERT_DIR/privkey.pem" 2>/dev/null | md5sum; }

# Let's Encrypt renews every ~60 days into the shared folder; pick the new
# certificate up without anyone restarting anything.
watch_certificate() {
  last=$(cert_stamp)
  while sleep 3600; do
    now=$(cert_stamp)
    if [ "$now" != "$last" ]; then
      log "certificate changed, reloading nginx"
      nginx -s reload && last=$now
    fi
  done
}

cat > "$headers" <<'EOF'
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "SAMEORIGIN" always;
add_header Referrer-Policy "same-origin" always;
EOF

case "$TLS_MODE" in
  off)
    log "TLS_MODE=off: plain HTTP only (fine for a trial; phones will not offer to install the app)"
    cp "$conf_dir/http.conf" "$target"
    ;;
  self-signed | letsencrypt | own)
    mkdir -p "$CERT_DIR"
    if [ ! -s "$CERT_DIR/fullchain.pem" ] || [ ! -s "$CERT_DIR/privkey.pem" ]; then
      log "no certificate in $CERT_DIR yet; making a self-signed one for $SERVER_NAME"
      make_self_signed
    fi
    # HSTS only with a certificate browsers trust: with a self-signed one it
    # would stop people clicking through the warning, for a whole year.
    if [ "$TLS_MODE" != "self-signed" ]; then
      echo 'add_header Strict-Transport-Security "max-age=31536000" always;' >> "$headers"
    fi
    port_suffix=""
    [ "$HTTPS_PORT" = "443" ] || port_suffix=":$HTTPS_PORT"
    sed -e "s|__HTTPS_PORT_SUFFIX__|$port_suffix|g" -e "s|__CERT_DIR__|$CERT_DIR|g" \
      "$conf_dir/https.conf" > "$target"
    watch_certificate &
    ;;
  *)
    log "unknown TLS_MODE '$TLS_MODE' (expected off, self-signed, letsencrypt or own)" >&2
    exit 1
    ;;
esac
