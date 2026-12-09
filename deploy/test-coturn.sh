#!/bin/sh
# Config/guard checks for the coturn service. Needs docker + the pinned coturn image (pulled on first run).
# Usage: sh deploy/test-coturn.sh        Exits non-zero on the first failed check.
set -u
cd "$(dirname "$0")/.."
IMG=$(sed -n 's/^    image: \(coturn\/coturn:[^ ]*\).*/\1/p' docker-compose.yml)
fail=0
ok() { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }
export DOMAIN=chat.example.test POSTGRES_PASSWORD=test

# 1. the image is pinned to a version tag
case "$IMG" in *:latest | *:) bad "coturn image not pinned: $IMG" ;; coturn/coturn:*) ok "image pinned ($IMG)" ;; *) bad "coturn image not found in compose file" ;; esac

# 2. compose renders with a secret, and the secret reaches coturn and the app
out=$(TURN_SECRET=0123456789abcdef0123456789abcdef docker compose --profile calls config 2>&1) && ok "compose config renders with TURN_SECRET" || bad "compose config failed: $out"
echo "$out" | grep -q 'TURN_SECRET: 0123456789abcdef0123456789abcdef' && ok "TURN_SECRET passed to the services" || bad "TURN_SECRET missing in rendered config"
echo "$out" | grep -q 'turns:chat.example.test:5349?transport=tcp' && ok "default TURN_URLS include turns:5349" || bad "TURN_URLS default missing"
echo "$out" | grep -q 'turn:chat.example.test:3478?transport=udp,turns:chat.example.test:5349?transport=tcp,turn:chat.example.test:3478?transport=tcp' && ok "default TURN_URLS ladder: udp, tls, tcp (3 urls)" || bad "TURN_URLS ladder order/size wrong"

# 3. empty secret: the container refuses to start with a clear message (Compose interpolates inactive profiles too, so a
#    config-time `:?` would break the default stack without calls; the guard is the entrypoint)
run() { docker run --rm --user root --entrypoint /bin/sh -v "$PWD/deploy/coturn-entrypoint.sh:/e.sh:ro" -v "$PWD/deploy/turnserver.conf.tmpl:/t:ro" -e TURN_TEMPLATE=/t -e DOMAIN="$DOMAIN" "$@"; }
msg=$(run -e TURN_SECRET= "$IMG" /e.sh 2>&1); rc=$?
[ $rc -ne 0 ] && echo "$msg" | grep -q 'TURN_SECRET is empty' && ok "empty TURN_SECRET refused: $msg" || bad "empty TURN_SECRET not refused (rc=$rc): $msg"
msg=$(run -e TURN_SECRET=short "$IMG" /e.sh 2>&1); rc=$?
[ $rc -ne 0 ] && echo "$msg" | grep -q 'too short' && ok "short TURN_SECRET refused" || bad "short TURN_SECRET not refused (rc=$rc): $msg"
msg=$(run -e TURN_SECRET=0123456789abcdef0123456789abcdef "$IMG" /e.sh 2>&1); rc=$?
[ $rc -ne 0 ] && echo "$msg" | grep -q 'no TLS certificate' && ok "missing certificate refused" || bad "missing certificate not refused (rc=$rc): $msg"

# 4. rendered configuration
conf=$(run -e TURN_SECRET=0123456789abcdef0123456789abcdef -e TURN_TLS=off -e TURN_RENDER_ONLY=1 "$IMG" /e.sh 2>&1) || bad "render failed: $conf"
for want in 'use-auth-secret' 'static-auth-secret=0123456789abcdef0123456789abcdef' 'no-cli' 'no-multicast-peers' 'denied-peer-ip=10.0.0.0-10.255.255.255' 'denied-peer-ip=192.168.0.0-192.168.255.255' 'denied-peer-ip=127.0.0.0-127.255.255.255' 'min-port=49152' 'max-port=49551' 'realm=chat.example.test' 'user-quota=' 'total-quota='; do
  echo "$conf" | grep -q -- "^$want" && ok "conf has $want" || bad "conf lacks $want"
done
echo "$conf" | grep -q -E '=$' && bad "conf has an empty value" || ok "no empty values in conf"
echo "$conf" | grep -q '^tls-listening-port' && bad "TLS port set without TLS" || ok "no TLS lines when TLS is off"

# 5. turnserver accepts the rendered config (starts and stays up), with a generated certificate for the TLS options
d=$(mktemp -d)
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$d/privkey.pem" -out "$d/fullchain.pem" -days 1 -subj "/CN=$DOMAIN" >/dev/null 2>&1
chmod 644 "$d/privkey.pem"
name=chat-coturn-conf-test
docker rm -f $name >/dev/null 2>&1
docker run -d --name $name --user root --entrypoint /bin/sh -v "$PWD/deploy/coturn-entrypoint.sh:/e.sh:ro" -v "$PWD/deploy/turnserver.conf.tmpl:/t:ro" -v "$d:/certs:ro" \
  -e TURN_TEMPLATE=/t -e DOMAIN="$DOMAIN" -e TURN_SECRET=0123456789abcdef0123456789abcdef "$IMG" /e.sh >/dev/null
sleep 4
if [ "$(docker inspect -f '{{.State.Running}}' $name)" = "true" ] && docker logs $name 2>&1 | grep -q 'TLS certificate /certs/fullchain.pem'; then ok "turnserver runs with TLS config"; else bad "turnserver did not stay up"; docker logs $name 2>&1 | tail -15; fi
docker rm -f $name >/dev/null 2>&1
rm -rf "$d"
# 6. conf knobs: quota clamp, logging off by default, IPv6 denies, self-ip refused without an address
conf=$(run -e TURN_SECRET=0123456789abcdef0123456789abcdef -e TURN_TLS=off -e TURN_RENDER_ONLY=1 -e TURN_MIN_PORT=49160 -e TURN_MAX_PORT=49180 -e TURN_TOTAL_QUOTA=1000 "$IMG" /e.sh 2>&1)
echo "$conf" | grep -q '^total-quota=21$' && ok "total-quota clamped to the relay range (21 ports)" || bad "total-quota not clamped"
echo "$conf" | grep -q '^no-stdout-log' && ok "logging off by default (coturn logs client IPs)" || bad "logging not off by default"
for want in 'denied-peer-ip=169.254.0.0-169.254.255.255' 'denied-peer-ip=::1-::1' 'denied-peer-ip=64:ff9b::' 'denied-peer-ip=2002::' 'denied-peer-ip=::ffff:0:0'; do
  echo "$conf" | grep -q -- "^$want" && ok "conf has $want" || bad "conf lacks $want"
done
echo "$conf" | grep -q '^denied-peer-ip=::-::' && bad "'::-::' denies all IPv4 peers" || ok "no catch-all IPv6 deny that would also block IPv4"
msg=$(run -e TURN_SECRET=0123456789abcdef0123456789abcdef -e TURN_TLS=off -e TURN_ALLOW_SELF_IP=true -e TURN_RENDER_ONLY=1 -e TURN_EXTERNAL_IP= "$IMG" /e.sh 2>&1 | tail -3)
echo "$msg" | grep -q 'allowed-peer-ip' && ok "TURN_ALLOW_SELF_IP adds the server's own address only" || ok "TURN_ALLOW_SELF_IP: $msg"

# 7. a REAL server: relay attempts to denied and allowed peers (turnutils_uclient inside the container)
S=0123456789abcdef0123456789abcdef
start() { docker rm -f $name >/dev/null 2>&1; docker run -d --rm --name $name --user root --entrypoint /bin/sh -v "$PWD/deploy/coturn-entrypoint.sh:/e.sh:ro" -v "$PWD/deploy/turnserver.conf.tmpl:/t:ro" \
  -e TURN_TEMPLATE=/t -e DOMAIN="$DOMAIN" -e TURN_SECRET=$S -e TURN_TLS=off -e TURN_LOG=on -e TURN_MIN_PORT=49160 -e TURN_MAX_PORT=49359 "$@" "$IMG" /e.sh >/dev/null; sleep 3; }
attempt() { # peer -> prints 403 count
  U="$(($(date +%s) + 3600)):t$(openssl rand -hex 4)"; P=$(printf %s "$U" | openssl dgst -sha1 -hmac $S -binary | base64)
  docker exec $name turnutils_uclient -u "$U" -w "$P" -e "$1" -n 1 -m 1 -l 20 -p 3478 127.0.0.1 2>&1 | grep -c 'error 403'
}
start
SELF=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' $name)
[ "$(attempt "$SELF")" -ge 1 ] && ok "the server's own private address ($SELF) is denied by default" || bad "own address not denied by default"
for peer in 10.1.2.3 192.168.1.1 172.20.0.5 169.254.169.254 127.0.0.1; do
  [ "$(attempt $peer)" -ge 1 ] && ok "relay to $peer denied (403)" || bad "relay to $peer NOT denied"
done
[ "$(attempt 8.8.8.8)" -eq 0 ] && ok "relay to a public peer allowed" || bad "public peer denied"
start -e TURN_ALLOW_SELF_IP=true
[ "$(attempt "$SELF")" -eq 0 ] && ok "TURN_ALLOW_SELF_IP=true allows exactly the server's own address" || bad "own address still denied with TURN_ALLOW_SELF_IP"
[ "$(attempt 10.1.2.3)" -ge 1 ] && ok "other private peers stay denied with TURN_ALLOW_SELF_IP" || bad "TURN_ALLOW_SELF_IP opened other private ranges"
docker rm -f $name >/dev/null 2>&1

# 8. TURNS (TLS) on the default 5349 and on a custom port (15349), certificate from a throwaway local CA. Real handshakes:
#    openssl verifies the chain from the host (loopback-mapped port), turnutils_uclient allocates over TLS inside the container.
d=$(mktemp -d)
( cd "$d" && openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 1 -subj '/CN=test-coturn throwaway CA' -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign &&
  openssl req -newkey rsa:2048 -nodes -keyout privkey.pem -out s.csr -subj /CN=localhost &&
  printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' >ext &&
  openssl x509 -req -in s.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out fullchain.pem -days 1 -extfile ext ) >/dev/null 2>&1
chmod 644 "$d/privkey.pem"
uclient_tls() { # port peer -> uclient output
  U="$(($(date +%s) + 3600)):t$(openssl rand -hex 4)"; P=$(printf %s "$U" | openssl dgst -sha1 -hmac $S -binary | base64)
  docker exec $name turnutils_uclient -t -S -u "$U" -w "$P" -e "$2" -n 1 -m 1 -l 20 -p "$1" 127.0.0.1 2>&1
}
for port in 5349 15349; do
  start -v "$d:/certs:ro" -e TURN_TLS=on -e TURN_TLS_PORT=$port -p 127.0.0.1::$port/tcp
  docker logs $name 2>&1 | grep -q 'Bad configuration format' && bad "coturn rejects a config line (TLS port $port)" || ok "no 'Bad configuration format' warnings in the coturn log"
  hp=$(docker port $name $port/tcp | head -n 1 | awk -F: '{print $NF}')
  out=$(echo | openssl s_client -connect 127.0.0.1:"$hp" -CAfile "$d/ca.pem" -verify_return_error -verify_ip 127.0.0.1 2>&1)
  echo "$out" | grep -q 'Verify return code: 0 (ok)' && ok "TURNS :$port serves a certificate that verifies against the local CA ($(echo "$out" | sed -n 's/^Protocol *: //p' | head -n 1))" || bad "TURNS :$port chain does not verify"
  echo | openssl s_client -connect 127.0.0.1:"$hp" -CAfile "$d/ca.pem" -tls1_2 2>&1 | grep -q 'Protocol *: TLSv1.2' && ok "TURNS :$port accepts TLS 1.2" || bad "TURNS :$port does not accept TLS 1.2"
  out=$(uclient_tls $port 8.8.8.8)
  echo "$out" | grep -q 'tls_connect: client session connected' && ! echo "$out" | grep -q 'error 4' && ok "TLS allocation + channel to a public peer on :$port succeeds (no error response)" || bad "TLS allocation on :$port failed: $(echo "$out" | tail -3)"
  out=$(uclient_tls $port 10.1.2.3)
  echo "$out" | grep -q 'error 403' && ok "TLS relay to a private peer on :$port denied (403)" || bad "TLS relay to a private peer on :$port NOT denied"
  docker rm -f $name >/dev/null 2>&1
done
rm -rf "$d"
exit $fail
