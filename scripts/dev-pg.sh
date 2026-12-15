#!/bin/sh
# Long-lived throwaway Postgres for the FAST test loop (docs/TESTING.md "Fast loop for agents").
# Own container name (chat-devtest-pg), own port (54329, loopback only), tmpfs data, NO volumes. Never touches chat_* or other containers.
# Usage: scripts/dev-pg.sh [start|stop|status|url]
set -eu
NAME=chat-devtest-pg
PORT=${DEV_PG_PORT:-54329}
URL="postgres://postgres:devtest@127.0.0.1:$PORT/postgres?sslmode=disable"
running() { [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || true)" = true ]; }
case "${1:-start}" in
  start)
    if ! running; then
      docker rm -f -v "$NAME" >/dev/null 2>&1 || true
      docker run -d --rm --name "$NAME" --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD=devtest \
        -p "127.0.0.1:$PORT:5432" postgres:17-alpine -c fsync=off -c synchronous_commit=off -c full_page_writes=off >/dev/null
    fi
    i=0
    until docker exec "$NAME" psql -U postgres -h 127.0.0.1 -Atc 'select 1' >/dev/null 2>&1; do
      i=$((i + 1)); [ $i -gt 100 ] && { echo "dev-pg: not ready" >&2; exit 1; }; sleep 0.3
    done
    echo "$URL" ;;
  stop) docker rm -f -v "$NAME" >/dev/null 2>&1 || true; echo "dev-pg stopped" ;;
  status) if running; then echo "running $URL"; else echo "stopped"; exit 1; fi ;;
  url) echo "$URL" ;;
  *) echo "usage: $0 [start|stop|status|url]" >&2; exit 2 ;;
esac
