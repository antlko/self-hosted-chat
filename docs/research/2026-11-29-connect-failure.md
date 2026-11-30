# "Connecting…" forever on one home Wi-Fi (2026-11-29)

Source: researcher report + orchestrator spot-check of `web-ui/src/api/ws.ts` (no handshake/welcome timer; only ping/pong timers after `welcome`).
Status: hypotheses, NOT verified on the affected network.

## Facts from code
- Start: `Engine.create` (offline-capable) -> `beginRunning()` -> `ws.start()`; URL = base with `ws` scheme + `/ws`, no subprotocol, auth by session cookie + Origin (`engine.ts:102-104,160-177`).
- `WsClient.connect()` (`api/ws.ts:147`): state `connecting`, awaits `beforeConnect` = `ensureSession()` = `GET /api/me` (15 s REST timeout, silent re-login on 401), then opens the WebSocket. No timer on the handshake or on waiting for `welcome`. A socket that never answers (or opens but never gets `welcome`) leaves the UI at "Connecting…" forever.
- Backoff 0.5 s -> 30 s; online/pageshow/visibility trigger an immediate retry.
- No SSE/long-poll/HTTP fallback exists; message sync and receipts go over WS only. REST covers auth, keys, invites, media, presence GET, push.
- Server sends `welcome` immediately after upgrade (`backend/internal/ws/ws.go:128-133`). Upgrade rate limit 30/min per IP.
- The service worker never touches `/ws`.

## Hypotheses (ranked)
1. Path stall to the Cloudflare edge on that network (DNS sinkhole, DPI, PMTU black hole): REST and WS both stall.
2. Middlebox passes the HTTP upgrade request but never relays the 101/frames (WS-specific): matches the missing-watchdog gap.
3. MTU/PMTU black hole. 4. Broken IPv6. 5. Cloudflare challenge/WAF for that IP. 6-9. QUIC blocked, WS-over-H2, clock, stale SW: unlikely.

## 2-minute checks on the affected Wi-Fi
- Open `https://<domain>/healthz` and `/api/me` in the phone browser: JSON in ~2 s => path ok; spinner => stall; block page => filtering. Compare with mobile data; try Android Private DNS off.
- From a laptop on that Wi-Fi: `curl -i --max-time 10 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'Origin: https://<domain>' https://<domain>/ws` => quick `401 {"error":"unauthorized"}` is healthy; a hang/non-JSON body => middlebox.

## Options
1. Connect watchdog (~10 s over beforeConnect + handshake + welcome) + diagnostic UI (REST ok vs WS blocked). Small, no backend change.
2. Long-poll/SSE fallback carrying the same JSON frames (`WebSocketLike` abstraction already exists at `ws.ts:7-15`; new backend handler under `backend/internal/ws`). Helps only hypotheses 2/7. Larger, security-sensitive.
3. Owner-side tunnel flags (`cloudflared --protocol http2`): does not touch the parents' path; diagnostic only.

Sources: socket.io how-it-works (HTTP long-polling fallback rationale); Cloudflare WebSockets docs; cloudflared run-parameters docs.
