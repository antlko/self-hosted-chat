#!/bin/sh
# Optional, Linux-only: the TLS-only call spec under a hostile network (no UDP except DNS, 150 ms delay, 3 % loss).
# Usage: sudo E2E_NETEM_OK=1 sh deploy/test-calls-netem.sh        (needs root, iptables, tc, docker, node; Chromium installed for Playwright)
#
# HOW: the calls e2e runs the real server and a real coturn container on the HOST LOOPBACK (127.0.0.1, random ports). This script
# therefore shapes `lo` of the machine it runs on: iptables drops every UDP packet on lo except port 53, and tc netem adds
# 150 ms delay and 3 % loss to lo. Then it runs the "dead UDP port + turns: only" spec (the call can only connect over TLS/TCP) and
# removes the rules again (trap, also on Ctrl-C). Because it touches the host's loopback (postgres, every local service slow down for the
# duration), it only runs on a DISPOSABLE Linux machine (CI runner, VM) and only when E2E_NETEM_OK=1 is set. It never touches docker
# volumes, containers outside the test run, or other interfaces.
# Port restriction note: the test ports are random (not 80/443); TCP stays open on lo, so "only 80/443" is modelled by "no UDP at all".
set -u
cd "$(dirname "$0")/.."

skip() { echo "SKIP - $1"; exit 0; }
[ "$(uname -s)" = Linux ] || skip "Linux only (found $(uname -s)); iptables/tc are not available here"
[ "${E2E_NETEM_OK:-}" = 1 ] || skip "set E2E_NETEM_OK=1 to confirm this is a disposable machine (the script shapes the loopback interface)"
[ "$(id -u)" = 0 ] || skip "needs root (NET_ADMIN) for iptables/tc"
for t in iptables tc docker node npx; do command -v "$t" >/dev/null 2>&1 || skip "$t not found"; done
docker info >/dev/null 2>&1 || skip "docker is not available"

RULE="-o lo -p udp ! --dport 53 -j DROP"
cleanup() {
  iptables -D OUTPUT $RULE 2>/dev/null
  tc qdisc del dev lo root 2>/dev/null
}
trap cleanup EXIT INT TERM

iptables -I OUTPUT $RULE || { echo "FAIL - cannot add the iptables rule (no NET_ADMIN?)"; exit 1; }
tc qdisc add dev lo root netem delay 150ms loss 3% || { echo "FAIL - cannot add the tc netem qdisc (no NET_ADMIN / sch_netem?)"; exit 1; }
echo "ok   - lo shaped: UDP dropped except 53, 150 ms delay, 3 % loss"

cd web-ui
E2E_NO_PERF=1 npx playwright test -c playwright.calls.config.ts --project=chromium -g "dead UDP port" "$@"
rc=$?
[ $rc -eq 0 ] && echo "ok   - TLS-only call connected over relayProtocol=tls under 150 ms / 3 % loss" || echo "FAIL - TLS-only call spec failed under netem (rc=$rc)"
exit $rc
