# Testing

Rule of the project: every feature has tests proportional to its risk, run against the real thing where the risk is in the seams
(real Go server + real Postgres + real browsers + real coturn), and nothing is skipped or loosened to get green. Waits in tests are
condition-based (poll until a state is true), never "sleep and hope".

## Layers and commands

| Layer | What | Command (from the repo root) | Needs |
|---|---|---|---|
| Go unit + integration | store, auth, API, WebSocket hub, media, push, TURN credentials, config, crypto reference implementation | `cd backend && gofmt -l . && go vet ./... && TEST_DATABASE_URL=postgres://u:p@localhost:5432/postgres?sslmode=disable go test -race -count=1 ./...` | Postgres (each test creates its own database; without `TEST_DATABASE_URL` the DB tests are skipped and say so) |
| Web unit | crypto, engine (fake backend), store, media, search, UI components | `cd web-ui && npx vitest run` | Node 24 |
| Types, lint, build | strict TS, eslint (XSS and `engine.internals` rules), production build, initial JS budget | `cd web-ui && npx tsc --noEmit && npm run lint && npm run build && npm run check:bundle` | |
| Engine integration | the headless client engine against the real Go binary and Postgres: 17 offline/sync/rollback scenarios | `cd web-ui && npm run test:integration` | docker, Go |
| Browser e2e | real stack in Chromium, WebKit and two phone profiles (Pixel 7, iPhone 14) | `cd web-ui && npx playwright install chromium webkit && E2E_NO_PERF=1 npx playwright test` (`--workers=1` for serial) | docker, Go |
| Calls e2e (no TURN) | `STUN_URLS=stun:127.0.0.1:9` (nothing answers), no `TURN_SECRET`: `/api/turn` is `direct`, two Chromium users call, host candidates, bytes flow, Settings shows the read-only line; the "could not connect directly" message is unit-tested only (no deterministic way to make loopback peers fail) | `cd web-ui && npx playwright test -c playwright.calls.config.ts --project=chromium -g "calls without TURN"` | docker (the shared setup also starts coturn); Chromium only |
| Calls e2e | two browsers through a real coturn container, relay-only (UDP, TCP, TURNS on a non-443 port, unreachable TURN, relay-port capacity) | `cd web-ui && npx playwright install chromium webkit firefox && npx playwright test -c playwright.calls.config.ts --project=chromium --project=webkit [--project=firefox]`, plus `sh deploy/test-coturn.sh` (config, guards, denied peers, TLS allocations on 5349 and 15349) | docker, openssl. WebKit/Firefox use a synthetic media stream (`e2e/syntheticMedia.ts`) |
| Deployment | redeploy keeps data, backup/restore, upgrade; **Cloudflare Tunnel mode** (stand-in proxy: setup link, register, login, WebSocket, cookie flags, HSTS/CSP, Origin, per-client-IP rate limits) | `scripts/verify-compose.sh`; compose invariants for both entry points: `docker compose --profile '*' config --format json \| node scripts/check-compose.mjs` | docker, Node, `cd web-ui && npm ci` |
| Perf | message-list frame budget with 10,000 messages (CPU-throttled), search benchmark, backend load | `cd web-ui && npx playwright test e2e/perf.spec.ts --project=chromium`, `node web-ui/scripts/bench-search.mjs`, `cd backend && go run ./cmd/loadgen -dsn ...` | an idle machine |

The Playwright global setup builds the SPA, builds a copy of the Go server with it embedded, and starts one throwaway `postgres:17-alpine`
container on a random loopback port (tmpfs, no volumes); every test gets its own database and its own server process. It never touches the
`chat_*` volumes. `E2E_NO_PERF=1` skips the timing-sensitive perf spec; `calls.spec.ts` is never part of the main config.

## Feature to tests

| Feature | Tests |
|---|---|
| Crypto protocol (keys, sender chains, SKD, envelope, media STREAM, safety number, invite proof, LDK wrap) | `web-ui/src/crypto/{vectors,primitives,properties,edge,interop}.test.ts` (shared vectors `docs/PROTOCOL-vectors.json`, bit-flip/replay/reorder/truncation properties, Go<->TS interop); `backend/internal/e2eref` (independent Go implementation that generates the vectors) |
| Accounts, login, setup token, registration modes, sessions, origin checks | `backend/internal/{auth,api,admin}/*_test.go`; `web-ui/src/session/session.test.ts`; e2e `features.spec.ts` (admin screen, real registration invite) |
| Chats, invites, groups, removal and rotation, key change | `backend/internal/{store,api}`; `engine/integration/s1,s7,s8,s14`; `engine/malicious.test.ts`; e2e `scenario1`, `scenario5` (removed member loses access), `scenario6` (key change blocks sending) |
| Send, ordering, idempotency, outbox, ticks | `backend/internal/store` (`TestSendIdempotentUnderConcurrency`: one client id -> one row) and `backend/internal/ws` (`TestSendAckFanoutAndIdempotency`); `engine/outbox.test.ts`; `sync/status.test.ts`; integration `s2,s3,s11,s12`; e2e `scenario2`, `scenario3` |
| **Sync and offline** | integration: offline recipient `s2`, offline sender `s3`, server restart mid-send `s4`, catch-up of 600+ messages `s5`, dropped frame / gap `s6`, pending-decrypt `s9`, rollback of local state `s10,s15`, defer until caught up `s16`, watchdog for a lost catch-up page `s17`; unit: `engine/{backlog,highwater,tabs,atrest}.test.ts`, `api/{ws,backoff}.test.ts`; e2e `scenario3` (offline queue + reload, no duplicates), `scenario4` (offline across 1200 messages, pagination), `pwa.spec.ts` test 2 (offline reload and send) |
| Multi-tab safety (one chain, one writer) | `engine/tabs.test.ts`; e2e `features.spec.ts` (passive tab) |
| Local data at rest (bodies, previews, drafts sealed; no plaintext marker in IndexedDB) | `engine/atrest.test.ts`, `store/idb.test.ts`; app lock in `features.spec.ts` |
| UI: layout, composer, sidebar, message list, i18n, themes | `features/{chats,composer,messages}/*.test.tsx`, `i18n/i18n.test.ts`, `app/prefs.test.ts`; e2e `layout.spec.ts`, `mobile.spec.ts`, `screens.spec.ts`, `features.spec.ts`; perf `perf.spec.ts` |
| First run: language picker, one-time install step (`features/notifications/askinstall.test.tsx`; e2e chromium with a synthetic `beforeinstallprompt`), one-time notification question | `features/onboarding/langpicker.test.tsx`, `features/notifications/ask.test.tsx`; e2e `firstrun.spec.ts` (fresh profile shows the picker, Русский switches the UI, not shown after reload; question appears/dismisses/never returns; blocked browser skips it). `e2e/fixtures.ts` pre-seeds `lang`, `notif-asked` and `install-asked` for every other test (`newUser(..., firstRun=true)` opts out) |
| Photos, files, voice | `web-ui/src/media/*.test.ts` (resize/EXIF, chunk crypto, resumable upload, streaming download, cache, recorder, player, opus fallback); `backend/internal/api/media_test.go` (limits, resume, quota race, slowloris, purge); e2e `media.spec.ts` (photo as photo/file, album, offline retry exactly once), `media-voice.spec.ts` (Chromium with its fake microphone; WebKit and, with `E2E_FIREFOX=1 ... --project=firefox`, Firefox with a synthetic microphone: MediaRecorder records from the synthetic stream on both, mp4/AAC on WebKit, and playback including the WASM Opus fallback works) |
| Search | `web-ui/src/search/*.test.ts` (tokenizer, folding, index core, service, hardening incl. plaintext-at-rest scan, wipe); e2e `search.spec.ts`; `node web-ui/scripts/bench-search.mjs` |
| Calls | `crypto/calls.test.ts`, `calls/{manager,turn}.test.ts`, `features/calls/calls.test.tsx`, `backend/internal/turn`, `sh deploy/test-coturn.sh` (guard, denylist, real denied/allowed relay attempts), e2e `calls.spec.ts` (UDP and TCP relay, chromium with fake devices; WebKit covers UI and permission-denied) |
| Push, service worker, PWA | `backend/internal/push/*_test.go` (RFC 8291 vector, VAPID, SSRF guard, only-offline, coalescing); `sw/sw.test.ts`, `pwa/*.test.ts`, `features/notifications`; e2e `pwa.spec.ts` (SW, offline shell, push display and click, toggle, badge, update flow) |
| Security headers, CSP, XSS, rate limits | `backend/internal/server` (headers on every response), `backend/internal/{ratelimit,api,ws}` limits; `web-ui/src/hardening.test.tsx` (hostile markup rendered as text); e2e fixture fails any test on a CSP or Trusted Types violation |
| Account gone / recovery, forgot passphrase, delete account | `engine/accountgone.test.ts` (3x401 -> event, 2x401 + success -> none, network/5xx/429/origin_denied/proxy 401 -> none, 403 disabled -> event, `deleteAccount` outcomes incl. locked), `features/onboarding/recovery.test.tsx`, `features/settings/account.test.tsx`, `features/admin/admin.test.tsx`, `app/eraseflow.test.ts`; e2e `account-gone.spec.ts` (server reset on an empty database at the same origin, link kept across the wipe, disabled, brief outage) and `account-delete.spec.ts` (delete from Settings with a group peer, last admin, lock screen sign out / delete / unreachable server), `erase.spec.ts` |
| Scanning an invite QR code | `features/onboarding/scan.test.tsx` (the real jsQR decodes a generated QR code; frame scaling; camera errors; camera asked for the back camera without audio; an invite and a setup link accepted; a foreign QR code refused with a hint and scanning goes on; blocked camera and missing API messages; Close/Escape stop the tracks; a stream that arrives after closing is stopped; dialog semantics and focus), e2e `scan-qr.spec.ts` (Chromium and WebKit: a canvas camera showing a real setup QR leads to "Your name" and registers, camera tracks end; foreign QR refused, Close returns focus to the button; blocked camera). NOT tested: a real phone camera (focus, glare, low light) |
| Deleting messages (for me / for everyone) | `engine/deletes.test.ts` (decodeBody strictness, authorization matrix incl. other member and other chat, out-of-order and pending-decrypt targets, replay after tombstone, non-deletable kinds, preview + unread recompute, intent bounds, outbox/offline/restart, `not-own`/`not-sent`), `search/service.test.ts` (live and while-closed index removal), `features/messages/delete.test.tsx` (menu via right-click / long-press / "..." button, dialog content and Cancel focus, focus return, media DELETE, tombstone, en/ru/uk); integration `s18-delete.itest.ts` (direct incl. offline recipient, group of 3 with a forged delete crafted through `enqueueBody`); e2e `delete.spec.ts` (A deletes for everyone, B deletes for me and after reload, only-for-me keeps B's copy, photo + blob DELETE) |
| Presence (online / last seen), side menu, active invite links | `backend/internal/api/presence_test.go` (visibility matrix: direct peer sees, stranger / group-only co-member / left peer / admin / unauthenticated / caller with `show_presence=false` never get presence over REST or WS; reciprocal hide; minute-precision last seen; offline debounce and flapping bound; `last_seen_at` write throttle), `api/invites_list_test.go` (own invites only, revoked/expired/used filtered, cap 200, 30 d default and max, delete by creator incl. registration invites), `hub/hub_test.go`, `db/db_test.go` (0032 on existing data); `engine/{presence,invitelinks}.test.ts`, `features/chats/{drawer,presenceText}.test.*` (open/close paths, focus, Escape, Back, no stale history entry; today/yesterday/older, en/ru/uk, midnight and DST edges with an injected clock/time zone), `features/messages/presence-ui.test.tsx` (offline hiding, 60 s recompute), `features/settings/presence-invites.test.tsx`; integration `s19-presence-invites.itest.ts` (real server: online -> offline with minute precision, hide both ways, third user and group-only co-member see nothing, list/delete/links); e2e `presence-menu.spec.ts` |
| Public engine facade | `engine/facade.test.ts`; `engine/internals-usage.test.ts` + eslint rule: features may not use `engine.internals` |
| Deploy: volumes survive, backup/restore | `scripts/verify-compose.sh`; CI job `compose` (`scripts/check-compose.mjs`) |
| Retention and media purge | `backend/internal/store`, `backend/internal/media` (purge rules in `docs/MEDIA.md`) |

## Sync and offline scenarios in detail

The offline behaviour is the part most likely to break and is covered at three levels:

1. **Fake backend (milliseconds, deterministic).** `engine/outbox.test.ts`: the same envelope bytes are resent after a reconnect or an engine restart, duplicates never create rows, the 64-frame send window, permanent vs transient refusals, per-chat ordering under back-off (asserted by order, not by elapsed time).
2. **Real Go server + Postgres (seconds).** `engine/integration/s1..s17`: two or more engines with in-memory stores against the actual binary: a recipient that was offline gets everything in order and the sender's ticks move 1 check -> 2 grey -> 2 accent; a sender that queued while offline sends exactly once; a server restart in the middle of sending loses and duplicates nothing; a restored/rolled-back local state rotates the sender key; a lost catch-up page is re-requested by the watchdog.
3. **Real browsers (tens of seconds).** `scenario3` (5 messages queued offline, reload, reconnect: no duplicates, order kept), `scenario4` (1200 messages while offline: catch-up and pagination to the first), `pwa.spec.ts` 2 (offline reload from the service worker, a message queued offline survives a second reload and goes out on reconnect), `media.spec.ts` offline photo (retries exactly once).

## Flaky tests found and fixed in S9

Root causes, not retries (all conditions are now state-based):

| Test | Cause | Fix |
|---|---|---|
| `src/media/upload.test.ts` "uploads real ciphertext in segments" and `download.test.ts` | compared multi-MB buffers with `Array.from(..)` + `toEqual` (millions of elements); about 0.3 s idle, past the 5 s timeout when the CPU is contended | compare with `Buffer.compare`; global vitest timeout 30 s for CPU-bound suites |
| `src/media/image.test.ts` "long side is limited to 1600" | CPU-bound, 5 s default timeout | global 30 s timeout |
| `src/search/service.test.ts` "no marker word ..." | the helper `idleDone` treated `progress === null` as "backfill finished", but progress is also null between the first indexed page and the first progress publish: it returned with 100 of 300 documents | `SearchService.backfilling` signal (true from start to the final flush); the helper waits for it |
| `src/engine/outbox.test.ts` "same-chat ordering under back-off" | slept 40 ms for "the refusal frame has been processed" and then asserted that nothing was sent within 150 ms of a 400 ms back-off: both are wall-clock guesses | wait for a later frame (frames are handled in order) before sending more; assert the send order instead of elapsed time; longer back-off |
| `e2e/search.spec.ts` flash animation | polled for a 1.4 s CSS animation after several slower assertions; under load the animation had ended | record the animation from its `animationstart` event (a listener on every animation, filtered by name) |
| every WebKit e2e (the "WebKit under load" failures) | the fixtures never closed the contexts made with `browser.newContext()`; every finished test left 2+ live pages (engine timers, reconnect loops, service worker) in the worker's browser, WebKit's UI process burned ~50 % CPU and each later test got slower (an app-lock test 4 s -> 40 s, admin screen 78 s, near the 90 s timeout) | `closeContexts()` in the fixtures (before the server stops, in a `finally`) |
| `e2e/media.spec.ts` offline photo (WebKit) | `route.abort` did not stop the upload fetch in WebKit, so the photo uploaded while "offline" and the waiting chip never showed | also `ctx.setOffline(true)`, restored with the `online` event |
| `e2e/scenario2.spec.ts` 2b (WebKit) | `setOffline` does not close an already open WebSocket in WebKit: B stayed connected and read the message while "offline" | also `net.off()` (drops sockets) |
| `e2e/pwa.spec.ts` 2 | relied on WebKit firing `online` after `setOffline(false)`; otherwise it waited out the reconnect back-off | dispatch `online` like a real browser |
| WebKit page error "Fetch API cannot load ... access control checks" | WebKit reports a deliberately aborted fetch as a page error even though the engine handles it and retries | ignored in `watchPage` for that exact message only |

## Measured numbers (copied from the design docs; re-run to refresh)

Search ([SEARCH.md](SEARCH.md); synthetic 1,000,000 messages, 200 chats, en/ru/uk; headless Chromium; macOS arm64 dev machine; `node web-ui/scripts/bench-search.mjs`):

| | desktop 1x | 4x CPU throttle |
|---|---|---|
| index build (core only) | 62k msg/s | 15k msg/s |
| query p50 / p95 / p99 | 1.4 / 11.9 / 26.8 ms | 5.5 / 45.6 / 104 ms |
| queries during a full compaction, p95 | 20.5 ms | 77.5 ms |
| real backfill of 250,000 messages | 19.5 s | 36.0 s |
| index on disk | 21.9 MB | |

Targets were p95 < 300 ms on desktop and < 1.5 s on a phone.

Backend load (`backend/cmd/loadgen`, in-process server, real Postgres 17 in docker, macOS arm64; 2026-11-28): seeded 100,000 messages in 2.0 s; WebSocket catch-up of 100,000 messages in 200 frames 3.6 s; 199 msg/s over 9 connections: send latency p50 3.3 ms, p95 8.2 ms, p99 12.9 ms, max 21.8 ms. Re-run with
`cd backend && go run ./cmd/loadgen -dsn postgres://u:p@localhost:5432/postgres?sslmode=disable -messages 100000 -rate 200 -secs 10`. It creates
and drops its own database. Targets ([ARCHITECTURE.md](ARCHITECTURE.md) section 8): send p95 < 50 ms at 200 msg/s; catch-up of 100,000 messages < 20 s.

Client engine ([CLIENT-ENGINE.md](CLIENT-ENGINE.md), `engine/perf.test.ts`): ingest of 20,000 messages with real crypto and the sealed store about 5.4 s; loading the latest page 0.8 ms.

Message list ([UX.md](UX.md), `e2e/perf.spec.ts`): 10,000 messages, 4x CPU throttle, 480 flings: frame p50 16.7 ms, p95 16.8 ms, p99 33.4 ms, 26 DOM rows. Initial JS budget: <= 110 KB gzip (`npm run check:bundle`, enforced in CI).

## Members can invite, Join with a link (S20)

* Go (`backend/internal/api/invites_member_test.go`, real Postgres): authorisation matrix of `POST /api/invites` (group: admin, member, rejoined member = 201; non-member, left, removed = 404; disabled = no session; direct: creator 201, other member 403, outsider 404, single use); a member's invite keeps 50 uses / 30 d cap and is listed for the member only; delete by creator and chat admin, not by another member (404); leave and removal kill the invites (join through them = 404); registration invites stay admin-only.
* Engine unit (`engine/vouch.test.ts`, `malicious.test.ts`): vouch by a non-admin verified member accepted (role unchanged); refused for a user the server never joined (also after a later announcement), for a member invited by someone else, from an unverified signer, from or for a member who left, with a wrong fingerprint/device (rejected only for the signer's own invitee), across chats, `others` from a non-inviter, self-vouch; group-name hijack.
* Engine integration (`engine/integration/s20-member-invite.itest.ts`): A admin, B joins via A, B invites C: A holds C `vouched`, C holds A `vouched`, B/C `verified`, messages in all directions, a forged `member_add` from B for a never-joined identity is ignored, a member cannot delete the admin's invite.
* UI (`features/chats/newchat-join.test.tsx`): third choice, paste/bare code/setup link/junk, mocked scanner, no camera, busy state; GroupInfo for member/admin/left/direct. Browsers (`e2e/scenario7.spec.ts`): member B invites C through group info (also listed in B's Settings), C and A talk; a registered user joins by pasted link, bad links, already a member.

## Archive and Delete chat

* Engine unit (`engine/archive.test.ts`, FakeBackend, 9 tests): archive/unarchive persist across a restart, closed chats never flagged, unknown chat rejected; an incoming message un-archives, an own message and a profile row do not; the erase list item by item (chat, messages incl. tombstone, pending-decrypt row, members, outbox, draft, `delintents`, `idxrm`, sender/receiver chains, `invite:`/`link:` secrets, early vouches), `chatDeleted` carries the media ids, the purge entry is durable and acknowledged; another chat with the same contact keeps messages, draft, receiver chain, trust and can still receive/send; an ACTIVE chat is left first and offline (`down`) / server error (500) erase nothing; `chat_state`, `msgs`, `msg`, `member`, `removed`, `dm` frames and a reconnect do not recreate a deleted chat (barrier = a later dm acked, no sleeps), the marker survives a restart and is lifted by `allowRejoin`; an interrupted deletion is finished at start; 30-day pruning.
* Search (`search/service.test.ts`): a deleted chat leaves the index live and while the index was closed; entries after `upTo` stay.
* UI (`features/chats/archive.test.tsx`, `features/media/purge.test.ts`): main list vs Archive screen, empty state, drawer item (hidden at 0, counts, unread badge, navigation), row menu by right-click / Menu key / long-press (not on tap or movement; the click after a long press is swallowed) / arrow keys / Escape, per-list items, confirmation texts for active vs closed chat and Cancel focus, error stays in the dialog, banner and info-screen buttons, route handling (`useLeaveDeletedChat`, also after a later history pop), en/ru/uk parity.
* Engine integration (`engine/integration/s21-archive-delete.itest.ts`, real server): archive, own send keeps it archived, incoming message un-archives; A leaves-and-deletes, B keeps writing (also while A is offline), A reconnects and restarts from its store: the chat stays gone with no `error` events; a second chat with the same peer is intact (trust, history, send and receive); offline `deleteChat` of an active chat erases nothing; closed chat erased directly.
* Browsers (`e2e/archive.spec.ts`): leave from the info screen -> closed chat only under Archive (drawer) -> delete from the banner -> gone after reload; archive from the row menu -> listed in Archive -> returns when B writes; delete from the archive list.
* Not tested: that the search index file shrinks (tombstones are dropped by compaction), OS notification history, behaviour of two tabs deleting the same chat at once (the second sees `not-found`).

## What is not tested (honest list)

- Real push delivery through FCM/APNs/Mozilla, real iOS Home Screen install and permission prompts.
- Real-device keyboards, real microphones/cameras and Android/iOS WebViews older than the supported floor. WebKit and Firefox run calls and voice with a **synthetic** stream (oscillator + canvas), which proves the app code path, not device capture, echo cancellation or camera selection. The iPhone-sized layout (`mobile-webkit`) is not run for calls: `calls.spec.ts` uses desktop selectors.
- Calls under load, and over networks that throttle UDP.
- TURN over TLS on **443** with a second public IP (documented in CALLS.md, no end-to-end test). TURNS on non-443 ports IS tested (Chromium only: WebKit/Firefox cannot be told to trust the throwaway test CA; the chain is verified with openssl, and `test-coturn.sh` does real TLS allocations), but a certificate from a public CA validated by a real browser is not.
- Relay-port numbers (CALLS.md) were measured on one laptop with three network interfaces, not on phones; the one-network figure is extrapolated.
- **Cloudflare Tunnel with the real cloudflared/Cloudflare**: the release check uses a stand-in Caddy proxy that sends `Host`, `X-Forwarded-For` (spoofed prefix, client, an extra edge hop) and `CF-Connecting-IP`; the real service needs an account. Whether the real cloudflared appends anything to `X-Forwarded-For` is not verified (hence `TRUST_CF_CONNECTING_IP`). TLS/Secure-cookie behaviour in a browser behind real HTTPS, WebSocket idle behaviour at Cloudflare's edge, Cloudflare Access/WAF/Bot Fight interaction and Cloudflare's 100 MB body limit (our segments are 1 MiB) are by design analysis, not tests.
- Firefox: only the calls spec is run (not the whole suite). Its TURN test config needs `media.peerconnection.ice.loopback` because the test coturn is on 127.0.0.1.
- A synthetic stream is not a real microphone: voice recording e2e on WebKit/Firefox proves MediaRecorder + upload + playback, not capture quality.
- Calls e2e on WebKit and Firefox run the same scenarios as Chromium except TURNS (needs a trusted certificate). One WebKit run of `TURN configured but unreachable` stalled at "Calling…" inside a full run and passed when re-run alone (twice); cause not found.
- TLS issuance by Caddy against Let's Encrypt (the release check uses plain HTTP on localhost).
- Behaviour in regions with active blocking; the notes in [SECURITY.md](SECURITY.md) are design intent, not measurements.
