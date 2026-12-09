# ADR-006: Calls reliability (signalling resend, watchdogs, ring path, TURN on 443)

Status: accepted for implementation 2026-12-09 (parts marked NEEDS APPROVAL wait for the operator). Source: adviser memo (Opus) over
`docs/research/2026-12-09-calls-connectivity.md` and `docs/research/2026-12-09-calls-ring-and-accept.md`; code facts spot-checked.

## Problem
Calls fail or hang on restrictive Wi-Fi; a ring shows late; Accept can sit in "Connecting" for ~30 s. Causes found in code:
a lost `offer`/`answer`/`ice` frame is never resent (`manager.ts` accept handler ignores duplicates); no ICE restart before first connect;
only `iceConnectionState` is watched (DTLS stall looks like a silent "active" call); `iceCandidatePoolSize: 0`;
a frozen page's socket counts as online up to 35 s (`CallStale`) so no push is sent; calls and messages share one push Topic
(a later message push replaces an undelivered call push, RFC 8030 5.4); default TURN URLs have no 443.

## Decisions
[do now] 1 reliable signalling (below). 2 first-connect watchdog. 3 watch `connectionState` (DTLS). 5 pre-warm PC + pool 1 + TURN creds refresh at 50 % and on visibilitychange.
6 callee sends `accept` BEFORE getUserMedia (mic opened in parallel; early offer stashed until PC+tracks ready; mic failure after accept => `hangup`, not `decline`).
8 `call_seen` ack. 9 separate call push Topic. 10 faster resume (visible after >20 s hidden => reconnect at once, no ping/pong wait; SW postMessage on call push => page `retryNow`).
11 sealed `ringing` signal callee->caller (caller shows "Ringing"). 12 desktop page notification also when visible but `!document.hasFocus()`.
14 local diagnostics. 15 URL defaults/quota/README/Tunnel-443 docs.
[do later] 4 PC rebuild with same certificate (needs capability flag; only if diagnostics show `dtls-stuck`). 7 offer-before-accept (measure first; if done: only relay candidates pre-accept, none in Direct mode).
13 notification Accept/Decline actions, ring-first hello ordering, skip /api/me pre-flight. 16 opt-in "Try direct connection?" prompt after failed relay call. 19 optional external TURN list (operator-only).
[reject] 17 per-network transport memory. 18 audio over WebSocket.

## Protocol changes (sealed `call` frames; no new envelope, no version bump)
Every resend is a NEW `seal()` with a new seq and the same SDP; the strict-increase seq rule, signatures and fingerprint pin are untouched.
- Optional `v:2` on accept/offer/answer (informational now). New type `ringing` (callee sends once when the incoming screen shows; old clients drop it).
- `ice` gets optional `end:true` on the null candidate: the sender then resends ALL local candidates of the current generation in chunks <= 32 (MAX_ICE), each sealed separately. `ice` leaves NOT_KEPT; pending list cap 24 frames per call.
- Caller on `accept`: not yet accepted => as today; already accepted and remote answer not yet applied => resend `offer` using `pc.localDescription.sdp` (includes gathered candidates), at most one per 2 s; else ignore.
- Caller answer watchdog: no `answer` 3 s and 6 s after an offer => resend the same offer (`localDescription`, not a new createOffer). Runs only while `!s.remoteSet`.
- Callee on `offer`: same `a=ice-ufrag` as applied remote offer => duplicate: no SRD, resend `answer` from `pc.localDescription.sdp`; new ufrag => ICE restart as today; no PC yet (Accept racing getUserMedia) => stash newest offer, apply after attachPeer.
- Caller on `answer`: `signalingState==='stable'` and ufrag matches current remote => duplicate, ignore.
- Callee keeps its 4 s `accept` repeat. Only the caller creates offers (callee asks with `restart`), duplicate detection by ufrag makes handlers idempotent. A changed fingerprint on any resend still fails the call.
- MIXED VERSIONS: an OLD callee that gets a duplicate offer may throw in setRemoteDescription and `handleBlob`'s catch calls `fail(s)` => would kill the call. So the new caller resends an offer ONLY (a) in reply to a duplicate `accept` (old callee only repeats accept before it has an offer) or (b) by the 3/6 s watchdog while no answer has arrived. The developer must PROVE this with a test (fake old peer). Old caller + new callee: extra `ice end` resends are harmless (addIceCandidate errors are caught per candidate).
- Timers (types.ts): ANSWER_RESEND_MS=3000, FIRST_CONNECT_RESTART_MS=[6000,14000] (caller, once both descriptions are set), DTLS_STALL_MS=8000, SLOW_HINT_MS=5000 ("slow network" hint), CONNECT_TIMEOUT_MS stays 30 s.
- Phase `active` only on `connectionState==='connected'`. ICE connected but DTLS not done after 8 s => end reason `dtls-stuck` + one ICE restart.
- Pre-warm: caller creates PC at call start; callee creates PC when the incoming screen appears, no tracks; both `iceCandidatePoolSize:1`; nothing reaches the peer before Accept; PC.close() on finish; mic never opens before Accept.

## Ring path
- `call_seen`: upgraded clients send `caps:["cs"]` in `hello` (optional field; document in PROTOCOL.md). Client `api/ws.ts` onmessage: on a `call` frame send `{t:"call_seen",callId}` immediately (before frameMu/crypto; < 80 B in the initial bundle). Server: for a `call` frame to a user with >=1 cs-capable live connection start a 2 s timer per (user,callId); first `call_seen` from any of the user's connections cancels it; on fire call `OnOffline` and reuse the per-callId push dedupe. Users without cs-capable connections keep `CallStale`. Map bounded (TTL 60 s, max entries), tested. Forged/withheld ack only suppresses the callee's own push.
- Call push Topic: `VAPID.CallTopic(user)` = HMAC with label `push-topic-call-v1|`, per-user and opaque, distinct from the message topic. Leak argument: the push operator already sees Urgency/TTL that differ for calls. `TestTopicDoesNotRevealKindAndIsPerUser` is rewritten to the new spec (both per-user/opaque/different from each other and from other users; body adds no kind); document rationale in PUSH.md. Spec change, not weakening.
- Honest limit: a PWA cannot loop a ringtone or ring through silent mode, no CallKit/full-screen intent.

## Connectivity ladder
- Default TURN_URLS (<= 3; Firefox warns >2): `turn:H:3478?transport=udp`, `turns:T:443?transport=tcp` when 443 is available else `turns:H:5349`, `turn:H:3478?transport=tcp`. Gathering is parallel so order is cosmetic. README must stop recommending `TURN_TLS=off`. `TURN_USER_QUOTA` default 24.
- Cloudflare Tunnel mode (no Caddy on host 443): document `TURN_TLS_PORT=443` + `turns:DOMAIN:443` (no approval needed).
- NEEDS APPROVAL (not implemented yet): optional compose service in profile `turn443` running the SAME app image with subcommand `sni-mux` (Go stdlib; reads SNI via recording conn + `tls.Server`/`GetConfigForClient`, aborts; splices bytes, never terminates TLS): host 443/tcp; SNI == TURN_HOST => coturn:5349; else Caddy internal port with PROXY v2 header; Caddy `listener_wrappers { proxy_protocol { allow <compose subnet> } tls }` (verify module exists in caddy:2-alpine; otherwise fall back to second IP). 443/udp stays on Caddy. Needs DNS `turn.DOMAIN`, second Caddy site block for its cert. Rejected: caddy-l4 custom build, nginx/HAProxy image, TURN-UDP on 443. Second-IP stays documented.
- Open researcher questions: do Chrome/Firefox send ALPN in TURN TLS ClientHello; is proxy_protocol in caddy:2-alpine.

## Diagnostics (lazy calls chunk only)
In-memory ring buffer of last 5 calls, never persisted/sent; Settings > Calls > "Call diagnostics" with Copy (only the link is outside the chunk). Records (ms relative to call start): browser family+major, navigator.connection type/effectiveType, ICE mode, per ICE URL kind (scheme/transport/port, host stripped), relay gathered + time, `icecandidateerror` errorCode only, state transitions (iceGathering/iceConnection/connection/dtls), signal types sent/received + resend counts (no SDP), selected pair local relayProtocol + candidate types, currentRoundTripTime, time to first inbound RTP byte, end reason (`no-relay|ice-failed|dtls-stuck|no-media|timeout|declined`). NEVER IPs, client ports, candidate strings, SDP, names, user ids, callId. A `CallLog` recorder is injected into the manager deps so tests assert on it.

## Tests
Unit (manager.test.ts + harness.test-util.ts, fake timers): drop exactly one offer / one answer / one accept / all ice of one side => connects without the 30 s timeout; duplicate offer/answer no-op; changed fingerprint on resend fails; early offer during getUserMedia; gUM denied after accept => hangup; connectionState gating; watchdog times; `ringing`; old-peer simulation (drops `v`, ignores `ringing`/`end`, and an old callee that fails on a duplicate offer).
Go: hub/push call_seen timer (ack => no push; no ack => push ~2 s; non-cs => CallStale; map bounded); CallTopic headers; (later) sni-mux.
Playwright (`playwright.calls.config.ts`, fake media, real coturn): Accept click -> dtls connected + packetsReceived>0 timing p50/p95; TURN_URLS forced to dead UDP + turns only, and TCP only; `dropIncoming` offer/answer/ice must connect <10 s; frozen callee page (CDP Page.setWebLifecycleState frozen) => push leaves within 3 s. Optional Linux netem script `deploy/test-calls-netem.sh`.
Manual (user): Android PWA screen off 30 min (tap Call -> notification time); iOS Home Screen locked; the problem Wi-Fi + copy diagnostics; same network on mobile data and VPN; Wi-Fi->cellular switch during Connecting; Firefox (146-157 has a DTLS stall bug, fixed 158); `turnutils_uclient -t -S -p 443` from the problem network.

## Implementation split
C1 client calls core: web-ui/src/calls/{manager,rtc,signals,types,turn}.ts, manager.test.ts, harness.test-util.ts, features/calls/runtime.tsx, CallLog recorder, docs/CALLS.md signalling section. C2 ring path: backend/internal/{hub,ws,push}, push/vapid.go, Go tests, web-ui/src/api/ws.ts, web-ui/src/sw, PROTOCOL.md, PUSH.md. C3 deploy part 1 (URLs/quota/README/Tunnel docs); part 2 (turn443) only after operator approval. C4 diagnostics UI + e2e (after C1, C2).
Reviewer must attack: seq/replay/pin with resends (changed fingerprint on duplicate); mixed old/new pairs (old callee duplicate offer); flooding of early frames/pending lists; forged call_seen + ack map growth; CallTopic privacy + rewritten test; diagnostics leakage (grep output for IPs/ports/ids); sni-mux slowloris/oversized ClientHello/PROXY spoofing/client-IP preservation (if built); bundle budget.
