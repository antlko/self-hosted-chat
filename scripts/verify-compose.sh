#!/usr/bin/env bash
# Release check for the one-file deployment: data must survive `down`, `up --force-recreate`, `pull` + re-up and an app image upgrade;
# a pg_dump backup must restore into a second database.
#
#   scripts/verify-compose.sh            # builds the image from this checkout
#   KEEP=1 scripts/verify-compose.sh     # leave the stack and test volumes running for inspection (prints how to remove them)
#
# SAFETY: everything uses a throwaway compose project name, throwaway container names, a test-only VOLUME_PREFIX
# (docker-compose.yml: `name: ${VOLUME_PREFIX}chat_pgdata`...) and a private env file, so a real deployment on the same host is never read or
# touched. Cleanup removes ONLY the volumes named below, by explicit full name; it never uses `down -v` and refuses any name without the
# test prefix. Needs: docker (compose v2.24+), node >= 20 and `cd web-ui && npm ci` (the API client uses the `ws` package), curl.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

RUN="$(date +%s)$$"
PROJECT="chatverify${RUN}"
PREFIX="zzverify${RUN}_"
TPROJECT="${PROJECT}t"
TPREFIX="${PREFIX}t_"
VOLUMES=("${PREFIX}chat_pgdata" "${PREFIX}chat_media" "${PREFIX}caddy_data" "${PREFIX}caddy_config" "${PREFIX}media_restore" "${TPREFIX}chat_pgdata" "${TPREFIX}chat_media")
IMG1="chat-verify:${RUN}-a"
IMG2="chat-verify:${RUN}-b"
W="$(mktemp -d "${TMPDIR:-/tmp}/chat-verify.XXXXXX")"
PASS="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
HTTP_PORT="${VERIFY_HTTP_PORT:-$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")}"
BASE="http://localhost:${HTTP_PORT}"
IMAGE="$IMG1"

say() { printf '\n== %s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

cat >"$W/test.env" <<ENV
COMPOSE_PROFILES=caddy
DOMAIN=http://localhost
POSTGRES_PASSWORD=${PASS}
VOLUME_PREFIX=${PREFIX}
HTTP_PORT=${HTTP_PORT}
ENV

write_override() {
  cat >"$W/override.yml" <<YML
services:
  app:
    image: ${IMAGE}
    container_name: ${PROJECT}-app
    environment:
      INSECURE_COOKIES: "true"           # test only: the stack here is plain HTTP on localhost
      PUBLIC_URL: ${BASE}
  postgres:
    container_name: ${PROJECT}-postgres
  caddy:
    container_name: ${PROJECT}-caddy
    ports: !override
      - "127.0.0.1:${HTTP_PORT}:80"
YML
}
write_override
dc() { docker compose -p "$PROJECT" --env-file "$W/test.env" -f docker-compose.yml -f "$W/override.yml" "$@"; }
tdc() { docker compose -p "$TPROJECT" --env-file "$W/tunnel.env" -f docker-compose.yml -f "$W/tunnel-override.yml" "$@"; }
psql_chat() { dc exec -T postgres psql -U chat -d "${2:-chat}" -tA -c "$1"; }

cleanup() {
  local rc=$?
  if [ "${KEEP:-}" = 1 ]; then
    echo "KEEP=1: stack left running. Remove with:"
    echo "  docker compose -p $PROJECT --env-file $W/test.env -f $ROOT/docker-compose.yml -f $W/override.yml down"
    echo "  docker volume rm ${VOLUMES[*]}   # test volumes only (and the tunnel-mode project ${TPROJECT} if step 11 ran)"
    exit $rc
  fi
  say "cleanup (test project and test-prefixed volumes only)"
  dc down >/dev/null 2>&1 || true # no -v, on purpose
  tdc down >/dev/null 2>&1 || true
  for v in "${VOLUMES[@]}"; do
    case "$v" in
      zzverify*) docker volume rm "$v" >/dev/null 2>&1 || true ;;
      *) echo "refusing to remove volume without the test prefix: $v" >&2 ;;
    esac
  done
  docker rmi "$IMG1" "$IMG2" >/dev/null 2>&1 || true
  rm -rf "$W"
  [ $rc -eq 0 ] && echo "verify-compose: ALL CHECKS PASSED" || echo "verify-compose: FAILED (exit $rc)" >&2
  exit $rc
}
trap cleanup EXIT
trap 'exit 130' INT TERM

wait_healthy() {
  local i status
  for i in $(seq 1 90); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "${PROJECT}-app" 2>/dev/null || echo none)"
    if [ "$status" = healthy ] && curl -fsS "${BASE}/healthz" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  dc logs --tail 40 app >&2 || true
  fail "app did not become healthy through Caddy (last status: $status)"
}

counts() { # users, devices, messages, media rows, chats
  psql_chat "SELECT (SELECT count(*) FROM users)||' '||(SELECT count(*) FROM devices)||' '||(SELECT count(*) FROM messages)||' '||(SELECT count(*) FROM media WHERE complete)||' '||(SELECT count(*) FROM chats)" "${1:-chat}"
}

for v in "${VOLUMES[@]}"; do docker volume inspect "$v" >/dev/null 2>&1 && fail "test volume $v already exists"; done
[ -d web-ui/node_modules/ws ] || fail "run 'cd web-ui && npm ci' first (the API client needs the ws package)"

say "1. build the app image from this checkout"
docker build -q --build-arg VERSION=verify-a -t "$IMG1" . >/dev/null

say "2. start app + postgres + caddy (plain HTTP on ${BASE}, project ${PROJECT})"
dc config -q
dc up -d
wait_healthy
dc config --volumes | sort | tr '\n' ' '; echo
for v in "${VOLUMES[@]:0:4}"; do docker volume inspect "$v" >/dev/null || fail "named volume $v was not created"; done

say "3. first run: read the one-time setup link from the log, register the admin, create data"
LINK=""
for _ in $(seq 1 20); do
  LINK="$(dc logs app 2>&1 | grep -o 'http[^ ]*/setup#[A-Za-z0-9_-]*' | tail -1 || true)"
  [ -n "$LINK" ] && break
  sleep 1
done
[ -n "$LINK" ] || fail "no setup link in the app log"
TOKEN="${LINK#*#}"
node scripts/verify-client.mjs seed "$BASE" "$TOKEN" "$W/state.json"
BEFORE="$(counts)"
echo "rows (users devices messages media chats): $BEFORE"
[ "$BEFORE" = "1 1 25 1 1" ] || fail "unexpected row counts after seeding: $BEFORE"
PGID="$(docker inspect -f '{{.Id}}' "${PROJECT}-postgres")"

check_persisted() {
  local what="$1" now
  wait_healthy
  now="$(counts)"
  [ "$now" = "$BEFORE" ] || fail "$what: rows changed: $now (expected $BEFORE)"
  node scripts/verify-client.mjs verify "$BASE" "$W/state.json" >/dev/null || fail "$what: API verification failed"
  echo "ok: $what (rows $now, login + messages + media blob verified through the API)"
}

say "4. docker compose down (no -v) then up -d"
dc down
[ -z "$(docker ps -aq --filter "name=${PROJECT}-")" ] || fail "containers still present after down"
for v in "${VOLUMES[@]:0:4}"; do docker volume inspect "$v" >/dev/null || fail "volume $v disappeared after down"; done
dc up -d
check_persisted "after down + up"

say "5. up -d --force-recreate (all containers replaced)"
dc up -d --force-recreate
[ "$(docker inspect -f '{{.Id}}' "${PROJECT}-postgres")" != "$PGID" ] || fail "postgres container was not recreated"
check_persisted "after --force-recreate"

say "6. pull + re-up with the same image (what an upgrade does when nothing changed)"
dc pull --quiet postgres caddy
dc up -d
check_persisted "after pull + up"

say "7. app upgrade: a new image tag replaces only the app container"
docker build -q --build-arg VERSION=verify-b -t "$IMG2" . >/dev/null
PGID="$(docker inspect -f '{{.Id}}' "${PROJECT}-postgres")"
APPID="$(docker inspect -f '{{.Id}}' "${PROJECT}-app")"
IMAGE="$IMG2"
write_override
dc up -d
[ "$(docker inspect -f '{{.Id}}' "${PROJECT}-app")" != "$APPID" ] || fail "app container was not replaced by the new image"
[ "$(docker inspect -f '{{.Id}}' "${PROJECT}-postgres")" = "$PGID" ] || fail "postgres was recreated by an app-only upgrade"
check_persisted "after app image upgrade"

say "8. backup: pg_dump, restore into a second database, compare"
dc exec -T postgres pg_dump -U chat -d chat --no-owner >"$W/backup.sql"
[ -s "$W/backup.sql" ] || fail "empty dump"
psql_chat "CREATE DATABASE verify_restore" postgres >/dev/null
dc exec -T postgres psql -U chat -d verify_restore -v ON_ERROR_STOP=1 -q <"$W/backup.sql" >/dev/null
RESTORED="$(counts verify_restore)"
[ "$RESTORED" = "$BEFORE" ] || fail "restored database differs: $RESTORED (expected $BEFORE)"
echo "ok: restored copy has the same rows ($RESTORED)"
psql_chat "DROP DATABASE verify_restore" postgres >/dev/null

say "9. media volume backup: tar the volume, restore into a second test volume, compare"
docker run --rm -v "${PREFIX}chat_media:/data:ro" -v "$W:/out" alpine:3 sh -c 'tar czf /out/media.tgz -C /data .' >/dev/null
docker volume create "${PREFIX}media_restore" >/dev/null
docker run --rm -v "${PREFIX}media_restore:/data" -v "$W:/out:ro" alpine:3 sh -c 'tar xzf /out/media.tgz -C /data' >/dev/null
A="$(docker run --rm -v "${PREFIX}chat_media:/data:ro" alpine:3 sh -c 'cd /data && find . -type f | sort | xargs sha256sum | sha256sum')"
B="$(docker run --rm -v "${PREFIX}media_restore:/data:ro" alpine:3 sh -c 'cd /data && find . -type f | sort | xargs sha256sum | sha256sum')"
[ -n "$A" ] && [ "$A" = "$B" ] || fail "media volume restore differs"
docker run --rm -v "${PREFIX}chat_media:/data:ro" alpine:3 sh -c 'find /data -type f | grep -q .' || fail "media volume holds no files"
echo "ok: media volume archive restores byte-identically"

say "10. final check"
check_persisted "final"

# ---------------------------------------------------------------------------------------------------------------------------
say "11. Cloudflare Tunnel mode (profile cloudflare): a local Caddy stands in for cloudflared (the real one needs a Cloudflare account)"
# The stand-in speaks like Cloudflare + cloudflared in front of the app: public Host, X-Forwarded-For with a spoofed prefix, the real
# client IP and an extra edge hop appended, and CF-Connecting-IP. The test client picks the "real" IP per request (X-Test-Client-IP).
# NOT tested here: TLS (the stand-in is plain HTTP, so Secure cookies are checked by flag, not by a browser), the real cloudflared.
TPORT="${VERIFY_TUNNEL_PORT:-$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")}"
TBASE="http://localhost:${TPORT}"
PUBLIC="https://chat.tunnel.test"
cat >"$W/tunnel.env" <<ENV
COMPOSE_PROFILES=cloudflare
POSTGRES_PASSWORD=${PASS}
VOLUME_PREFIX=${TPREFIX}
PUBLIC_URL=${PUBLIC}
TRUST_CF_CONNECTING_IP=true
CLOUDFLARE_TUNNEL_TOKEN=unused
ENV
cat >"$W/tunnel.Caddyfile" <<CF
{
	auto_https off
	admin off
}
:80 {
	reverse_proxy app:8080 {
		header_up Host chat.tunnel.test
		header_up X-Forwarded-For "{header.X-Forwarded-For}, {header.X-Test-Client-IP}, 203.0.113.1"
		header_up CF-Connecting-IP "{header.X-Test-Client-IP}"
		flush_interval -1
	}
}
CF
cat >"$W/tunnel-override.yml" <<YML
services:
  app:
    image: ${IMAGE}
    container_name: ${TPROJECT}-app
  postgres:
    container_name: ${TPROJECT}-postgres
  cloudflared:
    image: caddy:2-alpine
    container_name: ${TPROJECT}-proxy
    command: !override ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
    volumes:
      - ${W}/tunnel.Caddyfile:/etc/caddy/Caddyfile:ro
    ports: !override
      - "127.0.0.1:${TPORT}:80"
YML
tdc config -q
tdc config --services | sort | tr '\n' ' '; echo
tdc config --services | grep -qx caddy && fail "tunnel mode started Caddy"
tdc config --services | grep -qx coturn && fail "tunnel mode started coturn without the calls profile"
tdc up -d
for i in $(seq 1 60); do curl -fsS "${TBASE}/healthz" >/dev/null 2>&1 && break; sleep 2; done
curl -fsS "${TBASE}/healthz" >/dev/null || { tdc logs --tail 30 >&2; fail "app not reachable through the stand-in proxy"; }
[ -z "$(docker port "${TPROJECT}-app" 2>/dev/null)" ] || fail "app publishes a port in tunnel mode"
TLINK=""
for _ in $(seq 1 20); do
  TLINK="$(tdc logs app 2>&1 | grep -o 'http[^ ]*/setup#[A-Za-z0-9_-]*' | tail -1 || true)"
  [ -n "$TLINK" ] && break
  sleep 1
done
[ -n "$TLINK" ] || fail "no setup link in the tunnel-mode app log"
case "$TLINK" in "${PUBLIC}/setup#"*) echo "ok: setup link uses PUBLIC_URL (${TLINK%%#*})" ;; *) fail "setup link does not use PUBLIC_URL: ${TLINK%%#*}" ;; esac
VERIFY_ORIGIN="$PUBLIC" node scripts/verify-client.mjs tunnel "$TBASE" "${TLINK#*#}"
tdc down
for v in "${VOLUMES[@]:5:2}"; do docker volume inspect "$v" >/dev/null || fail "tunnel-mode volume $v missing after down"; done
echo "ok: tunnel-mode stack removed (volumes ${TPREFIX}* are test-only and removed at cleanup)"
