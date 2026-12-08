#!/usr/bin/env bash
# The HTTPS certificate.
#
#   sudo deploy/cert.sh status
#   sudo deploy/cert.sh letsencrypt            Let's Encrypt through your DNS provider's API; renews itself
#   sudo deploy/cert.sh manual                 Let's Encrypt with a TXT record you add by hand; renew by hand
#   sudo deploy/cert.sh import FULLCHAIN KEY   a certificate you already have (PEM files)
#   sudo deploy/cert.sh self-signed            a new self-signed one (testing: browsers warn)
#
# Options: --server-name NAME (change the name first)  --install-dir DIR
#          --credentials FILE (letsencrypt: NAME=value lines, for unattended use)  --yes
#
# Let's Encrypt checks that you control the name through a DNS TXT record, so
# the server never has to be reachable from the internet. It does need to reach
# Let's Encrypt and your DNS provider while issuing and renewing.

source "$(dirname "$0")/lib.sh"

usage() { sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

COMMAND="" ARGS=() CREDENTIALS_FILE="" NEW_NAME=""
while [ $# -gt 0 ]; do
  case $1 in
    --install-dir) set_install_dir "$2"; shift 2 ;;
    --server-name) NEW_NAME=$2; shift 2 ;;
    --credentials) CREDENTIALS_FILE=$2; shift 2 ;;
    --yes) ASSUME_YES=1; shift ;;
    -h | --help) usage ;;
    -*) die "unknown option $1" ;;
    *) if [ -z "$COMMAND" ]; then COMMAND=$1; else ARGS+=("$1"); fi; shift ;;
  esac
done
[ -n "$COMMAND" ] || usage 2

need_root
need_docker
need_installed

CERT_DIR="$(env_get DATA_DIR)/certs"
[ -n "$NEW_NAME" ] && env_set SERVER_NAME "$NEW_NAME"
NAME=$(env_get SERVER_NAME)

# acme_run [-e NAME=value ...] -- ACME.SH ARGS
acme_run() {
  local opts=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do opts+=("$1"); shift; done
  shift
  compose run --rm --no-deps "${opts[@]}" acme "$@"
}

install_issued() {
  acme_run -- --install-cert -d "$NAME" --ecc \
    --key-file /certs/privkey.pem --fullchain-file /certs/fullchain.pem
}

# Records the mode and restarts what depends on it.
apply_mode() {
  local mode=$1
  env_set TLS_MODE "$mode"
  env_set COOKIE_SECURE true
  if [ "$mode" = letsencrypt ]; then
    env_set COMPOSE_PROFILES letsencrypt
  else
    env_set COMPOSE_PROFILES ""
    compose --profile letsencrypt rm -sf acme >/dev/null 2>&1 || true
  fi
  up_and_wait
  # The entrypoint makes a stand-in certificate if there is none, and nginx
  # loads the files at start: restart to serve the new ones now.
  compose restart web >/dev/null
  up_and_wait
  ok "serving $(site_url)"
}

need_name() {
  if is_ipv4 "$NAME" || [ "$NAME" = localhost ]; then
    die "Let's Encrypt certifies names, not addresses ($NAME). Point a name such as library.your-school.cm at this server in your DNS, then run: deploy/cert.sh $COMMAND --server-name library.your-school.cm"
  fi
}

ask_email() {
  local email
  ask email "Email for Let's Encrypt expiry warnings" "$(env_get ACME_EMAIL)"
  [[ $email == *@*.* ]] || die "an email address is required"
  env_set ACME_EMAIL "$email"
  acme_run -- --register-account -m "$email" --server letsencrypt >/dev/null
}

cmd_status() {
  local tls; tls=$(env_get TLS_MODE)
  info "Mode:    $tls"
  info "Address: $(site_url)"
  [ "$tls" = off ] && return
  compose exec -T web sh -c \
    'openssl x509 -noout -subject -issuer -enddate -ext subjectAltName -in "$CERT_DIR/fullchain.pem"' \
    | sed 's/^/  /'
}

cmd_letsencrypt() {
  need_name
  step "Let's Encrypt for $NAME, through your DNS provider"
  info "Find your provider's code and the credentials it needs at"
  info "  https://github.com/acmesh-official/acme.sh/wiki/dnsapi"
  info "For example Cloudflare is dns_cf (CF_Token, CF_Account_ID), OVH is dns_ovh"
  info "(OVH_AK, OVH_AS, OVH_CK), GoDaddy is dns_gd (GD_Key, GD_Secret)."

  local provider kv creds=()
  ask provider "Provider code" "$(env_get ACME_DNS_PROVIDER)"
  [[ $provider =~ ^dns_[a-z0-9_]+$ ]] || die "expected a code such as dns_cf, got '$provider'"

  if [ -n "$CREDENTIALS_FILE" ]; then
    while IFS= read -r kv || [ -n "$kv" ]; do
      [[ $kv =~ ^[A-Za-z_][A-Za-z0-9_]*=.+ ]] && creds+=(-e "$kv")
    done < "$CREDENTIALS_FILE"
  else
    info "Enter the provider's credentials as NAME=value, one per line; an empty line ends."
    info "They are kept in $(env_get DATA_DIR)/acme for renewals, readable by root only."
    while read -r -p "  > " kv && [ -n "$kv" ]; do
      [[ $kv =~ ^[A-Za-z_][A-Za-z0-9_]*=.+ ]] || { warn "expected NAME=value"; continue; }
      creds+=(-e "$kv")
    done
  fi
  [ ${#creds[@]} -gt 0 ] || die "no credentials given"

  ask_email
  step "Issuing (a few minutes: Let's Encrypt waits for the DNS record to spread)"
  local rc=0
  acme_run "${creds[@]}" -- --issue --dns "$provider" -d "$NAME" \
    --server letsencrypt --keylength ec-256 || rc=$?
  # 2 means a valid certificate already exists and nothing needed doing.
  [ $rc -eq 0 ] || [ $rc -eq 2 ] || die "Let's Encrypt did not issue a certificate (output above)."
  install_issued
  env_set ACME_DNS_PROVIDER "$provider"
  apply_mode letsencrypt
  ok "renewals run automatically in the acme container"
}

cmd_manual() {
  need_name
  step "Let's Encrypt for $NAME, with a TXT record added by hand"
  warn "Certificates last 90 days and this mode cannot renew itself: run it again"
  warn "every two months or so. 'deploy/cert.sh letsencrypt' renews on its own."
  ask_email
  acme_run -- --issue --dns -d "$NAME" --server letsencrypt --keylength ec-256 \
    --yes-I-know-dns-manual-mode-enough-go-ahead-please || true
  info ""
  info "Create the TXT record shown above at your DNS provider, wait until it is"
  info "visible (a few minutes), then press Enter."
  read -r _
  acme_run -- --renew -d "$NAME" --ecc --server letsencrypt \
    --yes-I-know-dns-manual-mode-enough-go-ahead-please \
    || die "Let's Encrypt could not see the TXT record yet. Wait a little and run this again."
  install_issued
  apply_mode own
}

cmd_import() {
  [ ${#ARGS[@]} -eq 2 ] || die "usage: deploy/cert.sh import FULLCHAIN.pem PRIVKEY.pem"
  local cert key
  cert=$(realpath "${ARGS[0]}"); key=$(realpath "${ARGS[1]}")
  [ -r "$cert" ] && [ -r "$key" ] || die "cannot read $cert or $key"

  step "Checking the certificate and key"
  compose run --rm --no-deps -v "$cert:/in/cert.pem:ro" -v "$key:/in/key.pem:ro" \
    --entrypoint sh web -c '
      openssl x509 -noout -in /in/cert.pem 2>/dev/null || { echo "not a PEM certificate"; exit 1; }
      c=$(openssl x509 -noout -pubkey -in /in/cert.pem | openssl sha256)
      k=$(openssl pkey -pubout -in /in/key.pem 2>/dev/null | openssl sha256)
      [ "$c" = "$k" ] || { echo "the key does not belong to this certificate"; exit 1; }
      openssl x509 -noout -subject -enddate -ext subjectAltName -in /in/cert.pem' \
    | sed 's/^/  /' || die "certificate rejected"

  install -d -m 700 "$CERT_DIR"
  install -m 644 "$cert" "$CERT_DIR/fullchain.pem"
  install -m 600 "$key" "$CERT_DIR/privkey.pem"
  apply_mode own
  info "Renew it before it expires, then import the new files the same way."
}

cmd_self_signed() {
  rm -f "$CERT_DIR/fullchain.pem" "$CERT_DIR/privkey.pem"
  apply_mode self-signed
  warn "Browsers will warn about this certificate, and phones will not install the app."
}

case $COMMAND in
  status) cmd_status ;;
  letsencrypt) cmd_letsencrypt ;;
  manual) cmd_manual ;;
  import) cmd_import ;;
  self-signed) cmd_self_signed ;;
  *) usage 2 ;;
esac
