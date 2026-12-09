# Calls: ring on time, connect on Accept (2026-12-09)

Read-only investigation (code + web). User problems: (A) the incoming call is seen late, sometimes only once the app is opened and
caught up; (B) after Accept the call sometimes says "Connecting" and never connects, or takes a long time.
Tags: [established] = read in code here or stated by a primary source; [emerging] = new or partly shipped platform feature;
[opinion] = engineering judgement / estimate; [unverified] = plausible, not checked on a device.
No latency was measured on real devices for this note. Every number below is either a timer from the code or an estimate.

## 1. Latency anatomy (from code)

### 1a. Caller taps Call -> callee sees/hears ring
| # | Step | Where | Cost |
|---|---|---|---|
| 1 | Runtime chunk load (lazy) if not yet prefetched | `features/calls/loader.ts:5`, idle prefetch `index.ts:72` | 0 to 1 RTT (SW cache) |
| 2 | `getUserMedia` (caller) before anything is sent | `calls/manager.ts:182` | 50-500 ms granted; seconds if prompted |
| 3 | TURN creds: cached from `probeTurn()` at boot; refetch when < 25 % of the 1 h ttl is left | `turn.ts:20`, `index.ts:57` | 0, or 1 HTTPS RTT after ~45 min of uptime |
| 4 | Seal + sign `ring`, relay; then outbox enqueue of the stored invite (IndexedDB, group seal, `send`) | `manager.ts:200-205` | tens of ms + 1 RTT to server + DB insert |
| 5a | **Callee online, page live**: `msg` frame -> serialized frame mutex -> decrypt -> `stored` -> runtime -> `incoming` -> tone | `engine.ts:176` (`frameMu`), `index.ts:66`, `runtime.tsx:99` | ~1 RTT + decrypt; fine |
| 5b | **Callee page hidden/frozen but socket open**: the server still counts it online until it has been silent 35 s (`CallStale`); no push until then; a frozen page does not run JS | `hub/hub.go:177`, `cmd/server/main.go:113`, client ping 25 s `api/ws.ts:55` | **0-35 s of nothing** (biggest avoidable gap) |
| 5c | **Callee offline**: ring relay frame -> `OnOffline` -> call priority queue -> push POST -> push service -> device -> SW `push` -> generic notification | `push/service.go:147-214,393-410`, `sw/sw.ts:64-79` | server < 100 ms; push service seconds (Doze: high urgency delivered "immediately" by FCM) |
| 6 | (after 5c) tap notification -> focus or `openWindow('/')` -> boot -> `GET /api/me` -> WS upgrade -> `welcome` -> `hello` -> DMs (<= 2000) -> all `chat_state`s -> first `msgs` page per chat **oldest first, 500 per page** -> decrypt -> `stored` -> ring | `sw/sw.ts:81-93`, `engine.ts:185,683`, `backend/internal/ws/ws.go:316-366`, `store/store.go:39` | 3 RTT + hello burst; if the caller's chat has > 500 unseen messages the invite only arrives after `sync_more` pages |
| 7 | A tab that was hidden comes back with a half-dead socket: `retryNow()` pings and waits for the pong before reconnecting | `api/ws.ts:128-135,56` (`PONG_TIMEOUT_MS` 10 s) | up to 10 s before the reconnect even starts |

Result: in the foreground the ring is ~1 RTT [established]. The "late ring" is 5b (silent 0-35 s gap), 6 (the notification is the
only thing that can be on time; the in-app ring needs full boot + catch-up), and 7 [established].

### 1b. Callee taps Accept -> first audio (current serial chain)
| # | Step | Where | Cost |
|---|---|---|---|
| 1 | `getUserMedia` (callee) BEFORE `accept` is sent | `manager.ts:315-327` | 50-500 ms (iOS PWA may prompt again [unverified]) |
| 2 | `turn.get()` then `new RTCPeerConnection`, `iceCandidatePoolSize: 0` | `manager.ts:516-522`, `rtc.ts:53` | 0-1 RTT |
| 3 | seal/sign `accept` -> server -> caller; caller verifies (frame queue) | `manager.ts:334`, `:382-432` | ~1 RTT (two half legs via server) |
| 4 | Caller: `attachPeer`, `createOffer`, `setLocalDescription` -> gathering STARTS now (relay: Allocate = 2 RTT to TURN; TCP/TLS URLs add TCP/TLS handshakes, per interface) | `manager.ts:436-445,551-560` | 2-4 RTT to TURN, partly overlapping |
| 5 | `offer` -> server -> callee; SRD, createAnswer, SLD -> callee gathering STARTS now | `manager.ts:464-478` | ~1 RTT + 2-4 RTT to TURN |
| 6 | `answer` + trickled `ice` (40 ms batches) back to caller | `manager.ts:523-549` | ~1 RTT |
| 7 | TURN CreatePermission/ChannelBind both sides, connectivity checks relay<->relay, DTLS handshake (2 RTT over the relayed path), SRTP | browser | ~3-4 relayed RTT |

Estimate: 6-10 serial RTTs plus two gUM/gathering stalls -> roughly 1.5-4 s on a good mobile network, much longer on lossy
networks [opinion]. Avoidable: steps 1-2 being before `accept`, gathering starting only at SLD (4,5), and the extra accept->offer leg.

### 1c. Why it can hang at "Connecting" for 30 s (defects found)
- **D-A1 Lost `offer` is never recovered.** The callee repeats `accept` every 4 s until the offer arrives (`manager.ts:341-347`), but
  the caller ignores every duplicate `accept` (`manager.ts:437`: `s.accepted` is already true). One lost offer = 30 s then failed
  (`CONNECT_TIMEOUT_MS`, `types.ts:63`) [established].
- **D-A2 Lost `answer` is never recovered**: nothing re-sends it, nothing asks for it [established].
- **D-A3 Lost ICE batch is never recovered**: `ice` is in `NOT_KEPT` (`manager.ts:100`). With `iceTransportPolicy: relay` each side has
  only a few relay candidates and a TURN server drops packets from peers it has no permission for, so losing one side's only batch
  makes the call unconnectable [established in code; TURN permission behaviour: RFC 8656 section 9].
- **D-A4 `sendRelay` = `ws.send()` returning true on a half-dead socket** (`engine.ts:1126-1128`, `api/ws.ts:115-124`): the pending
  list (`manager.ts:697-708`) only helps when the socket is known to be down. Frames written into a dead socket are lost silently.
- **D-A5 No recovery during the first connect**: ICE `failed` before `startedAt` ends the call (`manager.ts:574-576`), ICE `checking`
  without progress just waits for the 30 s timer; ICE restart exists only after a call was once connected (`:572-575,581`).
- **D-A6 A frozen/backgrounded caller** cannot process `accept` (ring frames come from a timer in that page); the callee sits at
  "Connecting" until the caller page runs again [inferred from Page Lifecycle, see section 3].

## 2. Making Accept near-instant: techniques and evidence

1. **Pre-warm at ring time (both sides)**: create the `RTCPeerConnection` while ringing with `iceCandidatePoolSize: 1`, so TURN
   allocations happen before SLD; pooled candidates are emitted immediately at SLD. The pool is used only for the first
   offer/answer and is frozen after SLD [established: Chromium intent to ship "ICE candidate pooling", webrtc-pc
   `iceCandidatePoolSize`, WPT `RTCConfiguration-iceCandidatePoolSize.html`]. Cost: TURN allocations for rings that are never
   answered (released by `pc.close()`; allocation lifetime otherwise 10 min, RFC 8656). Privacy: nothing is sent to the peer before
   Accept; the own TURN server learns the device is awake (it already sees all calls) [opinion].
2. **TURN creds with margin**: refresh in the background when < 50 % ttl remains and on `visibilitychange`, not lazily inside
   `attachPeer` [opinion]. `turn.ts` already dedupes in-flight fetches.
3. **getUserMedia only after Accept, but in parallel**: keep mic off while ringing (privacy, iOS shows the indicator), but send
   `accept` first and run gUM concurrently; add the track with `addTrack` before `createAnswer` [opinion; JSEP RFC 9429 allows
   adding tracks before the answer]. Never open the mic at ring time ("warm mic") [opinion: privacy + OS indicators].
4. **Offer before Accept** (Signal style: the caller's offer goes to the callee devices and each answers; signal.org/blog/ice-forking)
   [established for Signal's model]. Here: the caller sends a sealed `offer` right after the invite; the callee keeps it (already
   possible via the early buffer) and on Accept does SRD -> answer immediately. Saves the accept leg + caller gathering (~1-2 RTT +
   gather). Security: SDP is signed and the fingerprint pinned (unchanged); the callee would parse SDP before consent (more pre-auth
   surface; only from contacts with a direct chat); in **Direct mode** caller candidates expose the caller IP to someone who never
   answered -> send candidates only after `accept` (hold trickle) or only relay candidates before. Glare is unchanged (only the caller
   offers). Old callees ignore an offer before accept (`manager.ts:465`) -> keep the `accept -> offer` path as fallback: the caller
   re-sends the same offer when an `accept` arrives [opinion].
5. **Reliable signalling instead of "repeat accept every 4 s"**: per-frame ack (`ack{seq}` sealed, or implicit: the next frame
   acknowledges) with 1 s / 2 s / 4 s retry for `accept`/`offer`/`answer`; the caller answers a duplicate `accept` by re-sending its
   current offer; the callee answers a duplicate offer with its current answer. Replay protection stays: a re-send is a NEW sealed
   frame with a new seq carrying the same SDP (`sdp` identical -> pin check passes) [opinion].
6. **ICE in the SDP as backstop**: on the answer/offer side also re-send the full local candidate list once gathering completes
   (`icecandidate` null) or with every re-sent offer/answer, so a lost trickle batch heals itself [opinion; trickle ICE RFC 8838
   allows candidates in the SDP and trickled].
7. **Connect watchdog with a ladder**: no `connected` within 6-8 s of having both descriptions -> caller ICE restart (new offer,
   `iceRestart`), again at ~15 s, fail at 30 s; show "Connecting... (slow network)" after 5 s [opinion]. TURN-TCP/TLS is already in
   the candidate set (`turn` udp+tcp and `turns`) so the ladder is about re-gathering, not adding transports.
8. **"Ringing" state for the caller** (Telegram/WhatsApp show "Calling" -> "Ringing"): callee sends a sealed `ringing` once the
   incoming screen is up. Old callers drop the unknown type (`signals.ts` strict decode returns null) [established]. The caller then
   knows the callee device is live; also usable to cancel a pointless push (see 3).
9. **DTLS**: nothing to tune from JS; fingerprint pinning stays. The DTLS handshake starts as soon as a pair succeeds; pre-warming
   (1) and offer-first (4) are what shortens it [opinion].

Expected result with 1+3+4+5: Accept -> first audio ~ 1 relayed RTT for the answer + checks + DTLS = roughly 0.5-1.5 s on good
networks [opinion, must be measured, section 4].

## 3. Making the ring visible on time

### What platforms guarantee
- **RFC 8030**: `Urgency: high` is meant for "incoming phone call"; `TTL` caps retention; `Topic`: "A push message with a topic
  replaces any outstanding push message with an identical topic" (section 5.4) [established].
  -> **Bug D-B1**: the server uses ONE Topic per user for both kinds (`push/service.go:410`, PUSH.md:14). A message push sent after
  the 5 s fold window but before the call push was delivered (phone in Doze, flaky network) REPLACES the undelivered "Incoming call",
  including its `Urgency: high`. Use a separate per-user call topic (still an HMAC, still no kind in the body; the push operator can
  already tell calls by Urgency/TTL, so nothing new leaks) [established spec; FCM honours Topic for web: firebase docs "concept-options"].
- **FCM**: high priority is delivered immediately even in Doze and may wake the device; normal can wait for a maintenance window
  [established: firebase.google.com/docs/cloud-messaging/concept-options, android/message-priority]. Chrome maps Web Push
  `Urgency` onto this [emerging/unverified: old reports of high-priority web pushes not waking Chrome in Doze, chromium
  push-notifications-dev 2017].
- **Chrome userVisibleOnly**: a push without a notification is allowed only if a tab of the origin is **visible**, or a hidden budget
  allows it; otherwise Chrome shows "This site has been updated in the background" [established: Chromium
  `push_messaging_notification_manager.cc`]. So "always push calls, SW stays quiet when the page is visible" is feasible on Chrome;
  Safari revokes subscriptions after silent pushes (WebKit blog) -> keep always-notify on Safari.
- **Android notification sound/vibration**: since Android O channels decide sound/vibration; per-notification `vibrate` is ignored
  on Chrome Android [established for Android channels; Chrome detail from Chromium devs' statements, 2017-2020]. A web notification
  cannot loop a ringtone, cannot be a full-screen intent, cannot ring through silent mode. `navigator.vibrate` needs user activation
  (`ringtone.ts:51` likely silent in a page woken without a tap) [established for activation gating; device behaviour unverified].
- **iOS/iPadOS 16.4+**: Web Push only for Home Screen web apps; no silent pushes; no CallKit/PushKit, no full-screen call UI, the
  notification plays the default sound once; custom notification actions were reported ignored on 16.4 [established: WebKit blog
  "Web Push for Web Apps on iOS"; Apple forum thread 726793]. **Declarative Web Push** (iOS 18.4, macOS Safari 18.5) shows a
  notification from a JSON payload without running JS, which is more reliable when the SW is not started [emerging: webkit.org
  "Meet Declarative Web Push", Safari 18.4/18.5 notes]; tag coalescing reported broken on 18.4 (WebKit bug 319860) [emerging]. It
  would need the title in the payload: keep it generic ("Incoming call"), localized server-side from a non-identifying lang hint, or
  keep the JS path [opinion].
- **Page Lifecycle**: Chrome Android freezes background tabs (5 min rule; pages with audible audio or live WebRTC/MediaStreamTrack
  are exempt) [established/emerging: blink-dev "Freezing task queues in background on mobile", Chrome "Freezing on Energy Saver"
  post]. A frozen callee page with an open socket is exactly gap 5b.

**Honest limit** [established]: a browser PWA cannot ring like a native call (no CallKit/ConnectionService, no looping ringtone,
no lock-screen call UI, no ringing in silent mode). The best achievable: a high-urgency, non-collapsible, `requireInteraction`
notification that arrives within the push service's latency, one tap to an app that rings within ~1-2 s, and an in-page ringtone
whenever the page is alive and audio is unlocked.

### Techniques ranked for this repo
1. **Close gap 5b: call delivery ack + push fallback** (server). The callee's WS layer answers a `call` frame immediately with a
   transport ack `{t:"call_seen",callId}` from `onmessage` (before `frameMu`, no crypto). The server sends the call push if no ack
   from any callee socket arrives within ~2 s of the first frame of a call id (instead of waiting for 35 s of silence). Leaks nothing
   new (the server already sees callId and both user ids); a malicious callee can only suppress its own push [opinion].
   Cheaper alternative: lower `CallStale` to ~12 s and client ping to 10 s while hidden (more battery/traffic) [opinion].
2. **Separate call Topic** (D-B1) [established spec].
3. **Notification -> page in one hop**: SW `notificationclick` for `t:'c'` writes a short-lived "answer intent" (callId-less, just
   `{kind:'c',at}`) into its IndexedDB kv and posts it; the page that boots ranks the ring first: after `welcome`, request the newest
   page of direct chats with activity in the last 60 s before the general catch-up (or server: in `hello`, send direct-chat pages
   whose LastSeq changed in the last 60 s first, and newest-first for them) [opinion]. Push payload may carry the callId (encrypted
   end-to-end to the browser by RFC 8291; push operator cannot read it) so the page can wait for exactly that call [opinion].
4. **Accept / Decline actions** on the call notification (Chrome desktop + Android; not iOS): `actions:[{action:'accept'},
   {action:'decline'}]`, Accept opens/focuses the app with the intent flag and the page auto-accepts when the ring for that call
   appears (the user tapped Accept = consent). Decline opens nothing if a live client exists, else the page sends `decline` after boot
   [opinion; MDN `showNotification` actions].
5. **Wake an existing hidden tab**: on a call push the SW `postMessage`s every window client; the page calls `ws.retryNow()` and
   force-reconnects (no 10 s pong wait) [opinion]. Also: on `visibilitychange`/`pageshow`/`resume` after > 20 s hidden, reconnect
   immediately instead of ping-and-wait (`api/ws.ts:128-135`) [opinion].
6. **Skip the `/api/me` pre-flight** when the last successful one is < 5 min old (the WS upgrade authenticates by cookie; a 401/close
   triggers relogin): -1 RTT on every reconnect [opinion; `engine.ts:185,683`].
7. **Page notification also when visible-but-unfocused** (desktop: another app in front): today only `visibilityState==='hidden'`
   (`runtime.tsx:96`); add `!document.hasFocus()` [opinion]. Title flashing ("Incoming call") as a cheap desktop fallback.
8. Keep: `requireInteraction`, `renotify`, tag `chat-c`, TTL 45, `Urgency: high`, Badging for messages only, Wake Lock only during a
   call, BroadcastChannel not needed (one active tab per account via Web Locks) [established in code].
9. Audio unlock: first tap already unlocks (`index.ts:68-70`); a page opened from the notification has user activation from the
   click in Chrome for focus, but not necessarily for WebAudio autoplay [unverified] -> show the incoming screen even when silent and
   rely on the notification sound.

## 4. Test strategy
- **Ring latency (automated, Chromium)**: two contexts on the real Go server (`e2e/calls.stack.ts`), caller taps Call at `t0`
  (`performance.timeOrigin + now()` in page, compared via a shared server clock or by reading both from the test runner with
  `page.evaluate(() => Date.now())` on the same host), callee asserts `[data-call-phase=incoming]` at `t1`. Budget: p95 < 1.5 s on
  loopback. Variants: callee page `visibilityState` hidden via CDP `Emulation.setFocusEmulationEnabled` / `Page.setWebLifecycleState
  {state:'frozen'}` (CDP) to reproduce gap 5b and assert a push request leaves the server within 3 s (push target = local test
  endpoint, `PUSH_TEST_ALLOW_PRIVATE_TARGETS=1`) [established CDP methods; budget opinion].
- **Push path**: existing CDP `ServiceWorker.deliverPushMessage` test (`e2e/pwa.spec.ts:92`) extended: call push with the app
  closed -> click -> incoming screen within N s; with the separate call Topic, a unit test in `push/push_test.go` asserting headers.
- **Accept -> media**: `--use-fake-device-for-media-stream` (already in `playwright.calls.config.ts:27`), real coturn; measure from
  the Accept click to the first `inbound-rtp` `packetsReceived > 0` and `transport.dtlsState === 'connected'` via `getStats()` polling
  every 50 ms (existing hook `e2e/calls.spec.ts:43-72`); record `candidate-pair` `currentRoundTripTime`. Run UDP, TCP, TLS variants.
- **Loss / delay**: drop exactly one `offer`, one `answer`, one `ice` frame with the existing `dropIncoming` hook (`api/ws.ts:51`) or
  a page-side WebSocket shim -> must still connect within 10 s (today: fails at 30 s -> regression tests for D-A1..A3). Delay: `tc
  netem` on the coturn container or Chromium `--force-fieldtrials`/CDP `Network.emulateNetworkConditions` (affects HTTP/WS only,
  not UDP media [established CDP limitation]).
- **Deterministic timers**: manager unit tests with fake timers (`calls/manager.test.ts`, `harness.test-util.ts`) for retry ladders,
  watchdog and ack logic; no wall-clock sleeps in e2e, only condition waits.
- **Manual on real devices (cannot be automated here)**: Android Chrome PWA in Doze (screen off 30+ min) -> time from tap Call to
  notification; Android with the app swiped away; iOS 17/18 Home Screen app locked; Declarative Web Push on iOS 18.4+; notification
  actions on Android; mobile data <-> Wi-Fi handover during "Connecting"; a carrier network that blocks UDP (TLS path).

## 5. Prioritised change list for this repo
| P | Change | Files | Gain | Security | Cost |
|---|---|---|---|---|---|
| 1 | Recover lost offer/answer: caller re-sends its current offer on duplicate `accept`; callee re-sends its current answer on a duplicate offer; caller re-sends the offer if no answer within 3 s | `calls/manager.ts:437,464-478,551-560` | fixes "never connects" from one lost frame (30 s -> ~4 s) | new seq per re-send, pin unchanged | S |
| 2 | Heal lost ICE: on gathering complete send the full candidate list once more; include it with every re-sent offer/answer; keep `ice` in pending | `manager.ts:100,523-549` | fixes relay-only dead calls | unchanged (sealed) | S |
| 3 | First-connect watchdog: ICE restart at 7 s and 15 s while `checking`/`failed` before `startedAt`; "slow network" hint at 5 s | `manager.ts:563-591`, `types.ts:63` | turns 30 s failures into ~8-16 s recoveries | unchanged | S |
| 4 | Call push not blocked by a frozen socket: transport `call_seen` ack, push if no ack in 2 s (or `CallStale` 35 s -> ~12 s) | `backend/internal/hub/hub.go:177`, `push/service.go:252`, `ws/ws.go` frame switch, `web-ui/src/api/ws.ts` onmessage | ring notification 0-35 s -> ~2 s + push latency | server learns only "socket alive", which it already infers | M |
| 5 | Separate call Topic (per-user HMAC with a different label) | `push/service.go:410`, `push/vapid.go` | a message no longer replaces an undelivered call push | push operator sees two topics per user (it already distinguishes calls by Urgency/TTL) | XS |
| 6 | Pre-warm: create the PC at ring time with `iceCandidatePoolSize: 1` (callee on `incoming`, caller on `outgoing`); refresh TURN at 50 % ttl | `manager.ts:270-280,173-215,516`, `rtc.ts:46,53`, `turn.ts:20,41` | -2..4 TURN RTTs after Accept | TURN allocation for unanswered rings; nothing sent to the peer | S |
| 7 | Callee sends `accept` before gUM/attachPeer finish (buffer an early `offer`), gUM in parallel | `manager.ts:307-338,464` | -gUM time (50-500 ms) | mic still only after Accept | S |
| 8 | Offer before Accept (caller sends sealed offer after the invite; callee answers at once on Accept; Direct mode holds non-relay candidates until accept) | `manager.ts`, `signals.ts`, PROTOCOL.md, CALLS.md | -1 signalling RTT + caller gather | SDP parsed before consent; IP hidden by holding candidates | M |
| 9 | Notification Accept/Decline actions + boot intent; prioritise the ring chat in `hello` (recent direct chats first, newest page) | `sw/text.ts:35-48`, `sw/sw.ts:81-93`, `pwa/click.ts`, `backend/internal/ws/ws.go:353-366` | one tap instead of two; ring after boot without waiting for the full catch-up | generic text, no names; intent in IndexedDB not URL | M |
| 10 | Faster resume: reconnect at once after > 20 s hidden; SW pings window clients on call push; skip `/api/me` pre-flight when recent | `api/ws.ts:128-135`, `engine.ts:185,683`, `sw/sw.ts:64` | -up to 10 s on resume, -1 RTT per reconnect | none | S |
| 11 | Caller "Ringing" state via sealed `ringing` signal | `signals.ts:7-17`, `manager.ts:459`, `CallScreen.tsx`, `strings.ts` | UX: the caller knows it rings | sealed; old clients drop it | S |
| 12 | Measurements: ring-latency and accept-to-RTP e2e with frame-drop variants; record p50/p95 in TESTING.md | `e2e/calls.spec.ts` | makes the above verifiable | none | M |

Do 1-3 first (they explain "Connecting forever"), then 4-5 (they explain "I see the call late"), then 6-8 (speed), then 9-11.

## Sources
- RFC 8030 (TTL 5.2, Urgency 5.3, Topic 5.4): https://www.rfc-editor.org/rfc/rfc8030.html
- RFC 8291 / 8188 / 8292 (payload encryption, aes128gcm, VAPID): https://www.rfc-editor.org/rfc/rfc8291 , /rfc8188 , /rfc8292
- RFC 8656 TURN (permissions, allocation lifetime): https://www.rfc-editor.org/rfc/rfc8656 ; RFC 8838 Trickle ICE; RFC 9429 JSEP
- FCM priority and collapsing: https://firebase.google.com/docs/cloud-messaging/concept-options ,
  https://firebase.google.com/docs/cloud-messaging/customize-messages/setting-message-priority
- Chrome Doze report: https://groups.google.com/a/chromium.org/g/push-notifications-dev/c/gWsM4Hg2JZE
- Chromium userVisibleOnly enforcement: https://chromium.googlesource.com/chromium/src.git/+/main/chrome/browser/push_messaging/push_messaging_notification_manager.cc
- Android O web notifications / channels: https://medium.com/dev-channel/changes-to-web-notifications-in-android-o-6055bf8bac90
- MDN showNotification (actions, requireInteraction, renotify, silent, vibrate): https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerRegistration/showNotification
- WebKit: Web Push for Web Apps on iOS: https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/ ;
  Meet Declarative Web Push: https://webkit.org/?p=16535 ; Safari 18.4: https://webkit.org/?p=16574 ; bug 319860:
  https://bugs.webkit.org/show_bug.cgi?id=319860 ; iOS actions forum: https://developer.apple.com/forums/thread/726793
- ICE candidate pooling: https://groups.google.com/a/chromium.org/d/msg/blink-dev/dWXRWoi5ueg/nFiVhj5LCAAJ ;
  WPT: https://searchfox.org/firefox-main/source/testing/web-platform/tests/webrtc/RTCConfiguration-iceCandidatePoolSize.html
- Page freezing: https://groups.google.com/a/chromium.org/g/Blink-dev/c/NKtuFxLsKgo ,
  https://developer.chrome.com/blog/freezing-on-energy-saver
- Signal offer to all devices: https://signal.org/blog/ice-forking/
