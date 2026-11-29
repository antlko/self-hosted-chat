# Calls (stage S7)

1:1 voice and video calls. Groups have no calls (the buttons are hidden).

## Protocol
1. Caller makes `callId` and a random 32-byte `callKey`, and sends a stored E2EE chat message `call{callId,callKey,video}` (this rings the callee and is the history entry).
2. Everything else is an ephemeral `call` relay frame (WS), sealed in `web-ui/src/crypto/calls.ts`:
   `ver(2) || seq(u32) || AES-256-GCM(ct) || ECDSA-P256 signature` (labels `call-v2`, `call-sig-v2`, see PROTOCOL.md). Key = HKDF(callKey, callId). Nonce prefix and AAD include the sender's device id (no nonce reuse if an account ever has several devices); AAD also has callId, direction, seq. Signed with the sender identity key, verified against the contact's pinned key. Receive `seq` must strictly increase (replay, duplicate, reorder rejected); a reflected frame fails (direction in AAD). The signed SDP carries the DTLS fingerprint, so the server cannot MITM media. The first fingerprint is pinned for the whole call (ICE restarts cannot swap the certificate).
3. Flow: callee `accept` -> caller `offer` -> callee `answer` -> trickled `ice` (batched). Only the caller makes offers; the callee asks with `restart`. Other signals: `decline`, `busy`, `hangup`.
4. Rules: ring timeout 45 s; one call at a time (a second caller gets `busy`); calls exist in DIRECT chats only (the server relays `call` frames only between members of a shared direct chat, and the client drops call messages of other chats); at most 3 incoming rings per peer per minute are looked at, the rest are ignored silently (no ring, no busy reply, no history entry); glare (both call): smaller `callId` wins, the loser answers it using the microphone it already holds; call messages older than 60 s never ring; early relay frames (before the call message is decrypted) are held briefly.
5. Reconnect: `disconnected` for 2.5 s or `failed` shows "Reconnecting", ICE restart now and every 8 s, give up after 30 s. First connection must succeed within 30 s.
6. TURN credentials (`GET /api/turn`, REST HMAC-SHA1, ttl 1 h) are cached, refreshed at 75 % of the ttl on long calls (new configuration + ICE restart).
7. `iceTransportPolicy: relay` by default. 'Direct connection' (all candidates; the peer sees your IP) is `localStorage['calls.direct']='1'`; the settings item is `features/calls/DirectToggle.tsx` (rendered by Settings, one line).

## Server (coturn, compose profile `calls`)
- Image pinned: `coturn/coturn:4.19.2-alpine`. `deploy/coturn-entrypoint.sh` renders `deploy/turnserver.conf.tmpl`, finds the certificate and starts turnserver (drops to `nobody`).
- Refuses to start when `TURN_SECRET` is empty or shorter than 16 characters. (Compose interpolates inactive profiles too, so a `:?` in the file would break the stack without calls; the guard is the entrypoint. `sh deploy/test-coturn.sh` checks it.)
- `use-auth-secret`, `no-cli`, `no-multicast-peers`, `no-tcp-relay`, TLS 1.2+. Denied as relay peers: private, loopback, link-local (incl. 169.254.169.254), CGNAT, benchmark/doc ranges, IPv6 loopback, IPv4-mapped, NAT64, 6to4, ULA, link-local. (`::-::` must not be used: coturn then denies all IPv4.) `sh deploy/test-coturn.sh` makes real relay attempts with `turnutils_uclient` and checks the 403s.
- Quotas: the app issues one stable TURN username per user (`<expiry>:<keyed hash of the user id>`, expiry aligned to the hour, no raw ids), so `user-quota` (`TURN_USER_QUOTA`, default 12 allocations) counts all of a user's allocations. `TURN_TOTAL_QUOTA` to the size of the relay range (never more than the number of relay ports); 1 MB/s per session; relay range 49152-49551 = 400 ports (`TURN_MIN_PORT`/`TURN_MAX_PORT`; sizing below). Any authenticated user (or anyone holding a valid credential for up to 2 h) can still consume relays up to these limits: size the range for your user count, and rotate `TURN_SECRET` (restart app and coturn) to cut off everyone. Registration mode `invite` (default) limits who is a user.
- Logging: coturn logs client IP addresses, so logging is OFF by default (`TURN_LOG=on` for debugging, then `docker logs chat-coturn`).
- Certificate: Caddy's (`caddy_data` mounted read-only, found by `DOMAIN`), or a standalone `fullchain.pem` + `privkey.pem` in `TURN_CERT_DIR` (default `./deploy/certs`). The container restarts itself when the certificate changes (checked every 6 h).
- Env: `TURN_ALLOW_SELF_IP` (default false), `TURN_LOG`, `TURN_USER_QUOTA`, `TURN_TOTAL_QUOTA`, `TURN_SECRET` (required), `TURN_URLS` (default `turns:DOMAIN:5349?transport=tcp, turn:DOMAIN:3478` udp and tcp), `TURN_TLS_PORT`, `TURN_LISTEN_IP`, `TURN_EXTERNAL_IP` (set it behind 1:1 NAT), `TURN_MIN_PORT`, `TURN_MAX_PORT`.

## Standalone coturn for your own compose file
`docker-compose.turn.yml` (repo root) is ONLY the coturn service: same pinned image and variables as the `calls` profile, `network_mode: host`, no Caddy volume, `TURN_SECRET` and `DOMAIN` required, **`TURN_TLS` defaults to `off`** (no certificate needed: `turn:` URLs only; `TURN_TLS=on` reads `fullchain.pem` + `privkey.pem` from `TURN_CERT_DIR`, default `./turn-certs`). It needs `deploy/turnserver.conf.tmpl` and `deploy/coturn-entrypoint.sh` next to it. README, "Calls with your own compose", has the copy-paste steps (Cloudflare Tunnel setups). `scripts/check-compose.mjs` keeps the file in step with the main compose (image, variables, no volumes); `docker compose -f docker-compose.turn.yml up -d` was run against the real image (container stays up).

## TURNS on other ports (tested)
`TURN_TLS_PORT` moves the TLS listener (default 5349), `TURN_URLS` must name the same port (`turns:DOMAIN:8443?transport=tcp`). Tested for a custom port (`calls.spec.ts`, a throwaway local CA, real coturn, relay-only; the relay candidate is `relayProtocol: tls` and media flows) and for 5349 and 15349 (`sh deploy/test-coturn.sh`: certificate chain verified with openssl, TLS 1.2 accepted, a real TLS allocation and a denied private peer through `turnutils_uclient -t -S`). The browser test needs `--ignore-certificate-errors` on Chromium (no way to trust a local CA in system roots), set only in `playwright.calls.config.ts`; WebKit and Firefox cannot be given such a flag for TURN, so that test is Chromium-only. NOT testable here: TLS on 443 itself (a second public IP) and a certificate from a public CA validated by a real browser.

## Cloud NAT and relaying between two callers on this server
Two callers are both relayed by this server, so one relay sends to the other relay's address, which is the server's own address. On a cloud VM with 1:1 NAT (AWS, GCP, Hetzner cloud...) that address is private or the public one is not reachable from inside, and the private-range deny blocks it. Set `TURN_EXTERNAL_IP=<public>/<private>` (needed anyway behind 1:1 NAT) and `TURN_ALLOW_SELF_IP=true`: exactly the server's own addresses (external, listen, primary interface) become valid peers; every other private range stays denied (tested). Check with two phones on different networks. Leave it off on a server with a public address on its interface.

## Firewall
| Port | Proto | Use |
|---|---|---|
| 3478 | tcp+udp | TURN |
| 5349 | tcp | TURN over TLS |
| 49152-49551 | udp | relay range (see capacity below) |

## Relay port capacity (measured)
Every TURN allocation holds one UDP relay port for as long as the call lasts (released when it ends: checked). Measured with `npx playwright test -c playwright.calls.config.ts --project=chromium -g "relay ports"` (`E2E_PORTS_N=6`, `E2E_PORTS_KIND=udp|tcp|tls|all`): N simultaneous real calls through the real coturn, counting the UDP sockets coturn holds in its range (`/proc/net/udp`).

| ICE servers handed to the clients | ports per call (both sides) | N=1..6 calls |
|---|---|---|
| `turn:...?transport=udp` only | 2 | 2, 4 (N=1,2) |
| `turn:...?transport=tcp` only, or `turns:` only | 6 | 6, 12 (N=1,2) |
| default of this repo (`turns` + `turn` udp + `turn` tcp) | 12 | 12, 24, 36, 48, 60, 72 |
| default, video call instead of voice | 12 | 12, 24 (N=1,2) |

Linear in N, no growth over time, video and voice use the same (one bundled transport). Why: a browser allocates one relay per ICE server URL **and, for TCP/TLS URLs, per network interface** (Chromium: one per Wi-Fi/VPN/Ethernet interface; the test laptop had three, so 3 per TCP URL and side). The 3-URL default measured 12 on that 3-network laptop. A phone with one network should need about `2 x 3 = 6` (extrapolated from the per-URL figures, NOT measured: no real phone here). Treat 12 as the planning figure; a machine with more interfaces can exceed it.

**Formula:** `simultaneous calls = floor(range size / ports per call)`. Defaults: range 49152-49551 = 400 ports, 12 ports per call (worst case) -> **33 calls** (about 66 if every client has one network, extrapolated). The old 200-port range gave 16 (33). `TURN_USER_QUOTA=12` covers one call plus an ICE restart (2 x 6) of the same user; `TURN_TOTAL_QUOTA` defaults to the range size. Fewer ports per call: remove the `turn:...?transport=tcp` URL from `TURN_URLS` (UDP + TLS is 8 worst case, 4 on one network; keep TLS for networks that block UDP).

**Widening the range:** set `TURN_MIN_PORT` / `TURN_MAX_PORT` in `.env` (e.g. `49152` / `50151` = 1000 ports -> 83 calls), `docker compose up -d`, and open the same UDP range in the firewall / port forward. coturn runs with `network_mode: host`, so compose needs no port mapping change and the range costs nothing. **Do not put coturn on a Docker bridge network with a published range**: Docker creates a userland proxy/iptables rule per published port, a few hundred ports take minutes to start and use a lot of memory; if you must, publish a small range or use host networking as this repo does. Keep the range inside 49152-65535 and away from other services' ports.

## TURN over TLS on 443 (censored networks)
Caddy owns 443 on the main IP. With a second public IP `IP2`: `HTTPS_PORT=IP1:443` (binds Caddy to IP1 only), `TURN_LISTEN_IP=IP2`, `TURN_TLS_PORT=443`, and `TURN_URLS=turns:DOMAIN:443?transport=tcp,turn:DOMAIN:3478?transport=udp` with `DOMAIN` resolving to IP2 for the TURN name (use a second hostname with its own certificate in `TURN_CERT_DIR`). Without a second IP, 5349/tcp is the TLS port.

## Tests
`cd web-ui && npx vitest run src/crypto/calls.test.ts src/calls src/features/calls`; `sh deploy/test-coturn.sh`; e2e: `npx playwright test -c playwright.calls.config.ts` (real Go server + real coturn container on loopback; WebKit has no fake media device, so it covers UI and the permission-denied path only).

## Cloudflare Tunnel mode and direct TURN
No way to open ports at all? Use [calls without TURN](#calls-without-turn-stun-only) (`STUN_URLS`).
A Cloudflare Tunnel carries only HTTP(S) and WebSocket, never TURN. With `COMPOSE_PROFILES=cloudflare,calls`: coturn runs unchanged (host network) and must be reachable directly. DNS: a record for the TURN host (`turn.example.com`) that is DNS only (grey cloud; a proxied record answers with Cloudflare's address and TURN never connects). `DOMAIN=turn.example.com` (coturn realm and certificate lookup), `TURN_URLS=turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp[,turns:turn.example.com:5349?transport=tcp]`, a certificate for the TURN host in `deploy/certs` for `turns:` (otherwise `TURN_TLS=off` and no `turns:` URL), `TURN_EXTERNAL_IP=<public>[/<private>]` behind NAT (a home server: forward 3478 tcp+udp, 5349 tcp and the relay range udp to it). Without direct reachability: chat works, calls end with "Connection lost" after about 30 s (e2e `TURN configured but unreachable`); with no `TURN_SECRET` the server answers 404 and the call buttons are hidden (unit test `host.test.ts`).

## Calls without TURN (STUN only)
For operators who cannot open any inbound port (for example everything behind a Cloudflare Tunnel). **Enable:** leave `TURN_SECRET` empty and set `STUN_URLS=stun:stun.cloudflare.com:3478` (comma list, at most 4 `stun:`/`stuns:` entries, checked at start; a bad value stops the server with a config error). `GET /api/turn` then answers `{"urls":[...],"username":"","password":"","ttl":3600,"direct":true}`; the client builds `iceServers:[{urls}]` without credentials and always uses `iceTransportPolicy: all` (a relay is impossible, so the saved relay-only setting does not apply and Settings shows a read-only line instead of the toggle). The STUN host comes only from the server response: no third-party address is in the client code or the CSP.
**Works for:** two phones that can reach each other peer to peer (most home Wi-Fi, many mobile networks). **Cannot:** symmetric NAT, CGNAT and many mobile networks; there is no relay fallback. If ICE fails or nothing connects within 30 s the call ends as an ordinary failed call (history shows it like any failed call) and the screen says "Could not connect directly. One of the phones is on a network that does not allow it (often mobile data). Try Wi-Fi." (en/ru/uk; chosen locally from the mode, nothing new on the wire; a call that connected and was later lost keeps the plain "Connection lost"). The peer may still see the generic "Call ended" if our hangup arrives before its own ICE fails. STUN-only credentials never expire, so no refresh and no ICE restart is scheduled during a call.
**Privacy:** the other person sees your IP address (candidates are exchanged inside the sealed signalling); the STUN operator sees that your IP asked for a binding, nothing else. Media stays DTLS-SRTP encrypted, signalling stays sealed and signed and the DTLS fingerprint is pinned, so the server still cannot MITM a call. The app server logs nothing about STUN or addresses. **Upgrade:** setting `TURN_SECRET` later switches to TURN with the relay-only default automatically (`STUN_URLS` is then ignored).

## Known gaps
Background-tab/closed-app ringing needs push (S8). Hardware Back during a call hangs up. No speaker switch on iOS (no API). TURN over TLS on 443 with a second IP is documented above but has no end-to-end test (non-443 TLS ports are tested, see above).
