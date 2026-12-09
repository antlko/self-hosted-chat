#!/bin/sh
# Starts coturn for the compose profile `calls`. Refuses to start without a TURN_SECRET.
# Renders /etc/turn/turnserver.conf.tmpl, finds the TLS certificate, restarts itself when the certificate changes
# (Caddy renews it; Docker's restart policy brings the container back with the new files).
set -eu

die() {
  echo "coturn: $*" >&2
  exit 1
}

[ -n "${TURN_SECRET:-}" ] || die "TURN_SECRET is empty. Put a long random value in .env (openssl rand -hex 32), then run again. Refusing to start."
[ "${#TURN_SECRET}" -ge 16 ] || die "TURN_SECRET is too short (at least 16 characters; use openssl rand -hex 32)."
[ -n "${DOMAIN:-}" ] || die "DOMAIN is empty. Set it in .env."

TMPL=${TURN_TEMPLATE:-/etc/turn/turnserver.conf.tmpl}
CONF=${TURN_CONF_OUT:-/tmp/turnserver.conf}
export TURN_TLS_PORT="${TURN_TLS_PORT:-5349}" TURN_MIN_PORT="${TURN_MIN_PORT:-49152}" TURN_MAX_PORT="${TURN_MAX_PORT:-49551}"
export TURN_LISTEN_IP="${TURN_LISTEN_IP:-}" TURN_EXTERNAL_IP="${TURN_EXTERNAL_IP:-}"
# quotas: total-quota never exceeds the number of relay ports (one allocation = one port)
case "$TURN_MIN_PORT$TURN_MAX_PORT" in *[!0-9]*) die "TURN_MIN_PORT/TURN_MAX_PORT must be numbers." ;; esac
[ "$TURN_MAX_PORT" -gt "$TURN_MIN_PORT" ] || die "TURN_MAX_PORT must be greater than TURN_MIN_PORT."
RANGE=$((TURN_MAX_PORT - TURN_MIN_PORT + 1))
# Measured (docs/CALLS.md): one call uses 2 relay ports per UDP url and, per TCP/TLS url, 2 x (number of network interfaces of the client); the default
# 3-url set measured 12 ports/call on a 3-network laptop (about 6 extrapolated for a one-network phone). A user quota of 24 leaves room for one ICE restart (12 would not).
export TURN_USER_QUOTA="${TURN_USER_QUOTA:-24}" TURN_TOTAL_QUOTA="${TURN_TOTAL_QUOTA:-$RANGE}"
[ "$TURN_TOTAL_QUOTA" -le "$RANGE" ] || TURN_TOTAL_QUOTA=$RANGE

# --- certificate -------------------------------------------------------------------------------------------------
CERT=
KEY=
if [ "${TURN_TLS:-on}" != "off" ]; then
  tries=0
  while :; do
    if [ -f /certs/fullchain.pem ] && [ -f /certs/privkey.pem ]; then
      CERT=/certs/fullchain.pem
      KEY=/certs/privkey.pem
      break
    fi
    c=$(find /caddy_data -path "*/certificates/*/${DOMAIN}/${DOMAIN}.crt" 2>/dev/null | head -n 1 || true)
    if [ -n "$c" ] && [ -f "${c%.crt}.key" ]; then
      CERT=$c
      KEY=${c%.crt}.key
      break
    fi
    tries=$((tries + 1))
    [ "$tries" -lt 30 ] || die "no TLS certificate for ${DOMAIN}: Caddy has not issued one yet, and /certs/fullchain.pem + /certs/privkey.pem (TURN_CERT_DIR) are missing."
    sleep 2
  done
  echo "coturn: TLS certificate $CERT"
fi
export TURN_CERT="$CERT" TURN_KEY="$KEY"
[ -n "$CERT" ] || export TURN_TLS_PORT=

# --- render ${VAR} lines; a line whose substituted value is empty is dropped --------------------------------------
awk '
  /^[ \t]*#/ || /^[ \t]*$/ { print; next }
  {
    line = $0
    while (match(line, /\$\{[A-Z_]+\}/)) {
      name = substr(line, RSTART + 2, RLENGTH - 3)
      line = substr(line, 1, RSTART - 1) ENVIRON[name] substr(line, RSTART + RLENGTH)
    }
    if (line ~ /=$/) next
    print line
  }
' "$TMPL" >"$CONF"
# TURN_ALLOW_SELF_IP=true: the server's own addresses (external ip(s), listen ip, primary interface address) become valid peers.
# Needed when both callers are relayed by this very server and its address is private (cloud 1:1 NAT, Docker); off by default.
if [ "${TURN_ALLOW_SELF_IP:-false}" = "true" ]; then
  ips="$(echo "${TURN_EXTERNAL_IP:-} ${TURN_LISTEN_IP:-}" | tr '/,' '  ') $(hostname -i 2>/dev/null | tr ',' ' ')"
  n=0
  for ip in $ips; do
    case "$ip" in 127.* | ::1 | 0.0.0.0 | "") continue ;; esac
    echo "allowed-peer-ip=$ip-$ip" >>"$CONF"
    n=$((n + 1))
  done
  [ "$n" -gt 0 ] || die "TURN_ALLOW_SELF_IP=true but no server address is known: set TURN_EXTERNAL_IP (public or public/private) or TURN_LISTEN_IP."
fi
# logging: coturn logs client IPs, so it is off unless TURN_LOG=on
if [ "${TURN_LOG:-off}" = "on" ]; then
  printf 'log-file=stdout\nsimple-log\n' >>"$CONF"
else
  printf 'no-stdout-log\nlog-file=/dev/null\n' >>"$CONF"
fi
# no TLS: also drop the TLS-only options
if [ -z "$CERT" ]; then
  grep -v -E '^cipher-list' "$CONF" >"$CONF.n" && mv "$CONF.n" "$CONF"
fi
[ "${TURN_RENDER_ONLY:-}" = "1" ] && { cat "$CONF"; exit 0; }

turnserver -c "$CONF" &
pid=$!
trap 'kill -TERM "$pid" 2>/dev/null || true' TERM INT
if [ -n "$CERT" ]; then
  sum=$(cksum <"$CERT")
  (
    while sleep 21600; do
      [ "$(cksum <"$CERT" 2>/dev/null)" = "$sum" ] && continue
      echo "coturn: certificate changed, restarting"
      kill -TERM "$pid" 2>/dev/null || true
      exit 0
    done
  ) &
fi
rc=0
wait "$pid" || rc=$?
# the trap interrupts the first wait; reap the real exit status
wait "$pid" 2>/dev/null || true
exit "$rc"
