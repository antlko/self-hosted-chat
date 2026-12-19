# Architecture decision memo (v1, 2026-11-27)
Written by the adviser, saved by the orchestrator. Tags: [E] established, [A] assumed, [V] verify before relying on it.
Orchestrator rulings are in section 9.

## 1. Stack and deployment
- **Backend:** Go (latest stable [V], >=1.24 for stdlib crypto/hkdf + crypto/ecdh). stdlib `net/http` ServeMux, `github.com/coder/websocket`, `pgx/v5` pool, `pressly/goose/v3` with embedded migrations, `golang.org/x/time/rate`, `SherClockHolmes/webpush-go` [V]. Hand-written SQL in a `store` package (no ORM).
- **DB:** `postgres:17-alpine` in its own container (PG18 moved the data dir [V]; pin 17, document upgrade).
- **Redis:** no. Single process, in-memory hub (userId -> conns). Multi-instance unsupported in v1.
- **TLS:** bundled Caddy container (auto HTTPS, reverse proxy to app:8080). Secure context is mandatory (WebCrypto, SW, getUserMedia). Alternative: own proxy in front, Caddy removed.
- **TURN:** `coturn/coturn`, `network_mode: host`, `use-auth-secret`, 3478 + TLS 5349, certs from Caddy mounted read-only; deny private ranges (`denied-peer-ip`).
- **Frontend:** Preact + @preact/signals + TypeScript + Vite; plain CSS custom properties; tiny history-API router. Lazy chunks: sqlite worker, QR scanner (jsQR), calls, media editor, mermaid (diagrams in articles, ADR-017; split into many on-demand chunks, never precached).
- **Embedding:** Vite builds `web-ui/dist`; Docker copies to `backend/internal/webui/dist`; `//go:embed all:dist`. `/api/*` and `/ws` to API; files served, else index.html. Hashed `/assets/*` immutable 1y; `index.html`/`sw.js` no-cache; precompressed .br/.gz. Dev: `-tags dev` proxies Vite.
- **Repo layout (moneyfly-like):**
```
backend/  cmd/server/main.go  internal/{config,db/migrations,store,auth,api,ws,hub,media,push,turn,ratelimit,admin,webui,e2eref}
web-ui/   src/{app,ui,i18n,crypto,sync,store(worker),features/{onboarding,chats,messages,composer,media,voice,search,calls,settings,admin},sw}  e2e/  tests/
deploy/   Caddyfile  turnserver.conf.tmpl
docs/     ARCHITECTURE.md research/ PROTOCOL.md(+vectors) SECURITY.md
Dockerfile docker-compose.yml Makefile CLAUDE.md README.md .github/workflows/docker-publish.yml
```
- **Dockerfile:** `node:24-alpine` (npm ci, build) -> `golang:<stable>-alpine` (`CGO_ENABLED=0 -trimpath -ldflags "-s -w -X main.version=$VERSION"`) -> `gcr.io/distroless/static:nonroot`. `VOLUME /data`. HEALTHCHECK via `server healthcheck` subcommand (no shell).
- **docker-compose.yml (single file):** services `app` (ghcr image, restart unless-stopped, depends_on postgres healthy), `postgres` (pg_isready healthcheck, no published port), `caddy` (80/443/443udp), `coturn` (host net). Volumes with explicit `name:`: `chat_pgdata:/var/lib/postgresql/data`, `chat_media:/data`, `caddy_data`, `caddy_config`. Env from `.env` (DOMAIN, POSTGRES_PASSWORD, TURN_SECRET, REGISTRATION_MODE, MESSAGE_RETENTION_DAYS, MAX_UPLOAD_MB). README warns: never `down -v`.
- **CI (ci.yml, removed; run these locally):** go vet + staticcheck + `go test -race` with Postgres service; npm ci, typecheck, eslint, vitest; Playwright e2e on compose stack; docker build (no push).
- **Publish docker-publish.yml:** as moneyfly (tags `v*` + workflow_dispatch, QEMU+buildx amd64/arm64, metadata-action semver/major.minor/latest/sha, gha cache, `packages: write`). Fetch real moneyfly files with `gh api` before copying [V].
- **README outline (moneyfly style):** intro; Why; Quick start (Compose with domain / behind own proxy / from source); Install as app; First run (admin setup link); How sync works; How encryption works; Calls (TURN ports/firewall); Backups and upgrades; Configuration (env table); Development; Documentation; Roadmap; License.

## 2. Crypto protocol (v1)
**Decision:** Sender-Keys/Megolm-style on WebCrypto P-256 primitives only. No Double Ratchet (no vetted browser libsignal; groups need sender keys anyway; hand-rolled DR too risky). Threats: server seizure, network capture; per-message key deletion = forward secrecy; rotation bounds post-compromise exposure.

Primitives: ECDSA P-256/SHA-256 (IEEE P1363 r||s, 64 B); ECDH P-256 deriveBits 256; HKDF-SHA256; HMAC-SHA256; AES-256-GCM (16 B tag). Public keys raw uncompressed (65 B). Ints u32 big-endian. `||` = concat.

**Per-device keys:** `IK` ECDSA identity (non-extractable). `SPK_i` ECDH signed prekey, rotated 7 days, private deleted 30 days after rotation; `spk_sig = Sign(IK,"spk-v1"||deviceId(16)||keyId(u32)||SPK_pub)`. `fp = SHA-256("fp-v1"||IK_pub)`. deviceId = UUID 16 raw bytes.

**Sender key (per chat, per sender device):** `skId` random u32, `CK_0` 32 random bytes, counter n from 0. `MK_n = HMAC(CK_n,0x01)`; `CK_{n+1} = HMAC(CK_n,0x02)`; overwrite CK_n. `HKDF(ikm=MK_n, salt=0^32, info="msg-v1", L=44)` -> AES key (32) + nonce (12). Receiver max skip 2000; skipped MKs stored encrypted, expire 30 d; each (senderDevice,skId,n) accepted once (replay rejected). Rotate (new skId, redistribute) on member removal/leave (mandatory), 7 days, 1000 messages, or sender IK change. New member gets current CK only (no history).

**Sender-key distribution (SKD), S -> device D:** verify D's `spk_sig`; ephemeral E; `ss=ECDH(E,SPK_D)`; `k=HKDF(ss,salt=E_pub||SPK_D_pub,info="skd-v1",L=32)`; `hdr=0x01||0x02||chatId||S.dev||D.dev||spkId(u32)||E_pub`; `ct=AES-GCM(k,nonce=random12,aad=hdr,pt=chatId||skId||n_start||CK_n)`; `sig=Sign(IK_S,hdr||nonce||ct)`; wire `hdr||nonce||ct||sig`. D verifies sig under S's trusted IK, then decrypts.

**Message envelope (opaque bytea on server):** `0x01(v)||0x01(type=msg)||skId(u32)||n(u32)||ct||sig(64)`. `AAD="msg-v1"||chatId(16)||senderDev(16)||clientMsgId(16)||v||type||skId||n`. `sig=Sign(IK_sender,AAD||ct)`. Verify+decrypt in batches (target design: a crypto Worker; NOT implemented yet: it runs on the main thread. The seam is `web-ui/src/sync/decrypt.ts`: `runDecryptJob` does the work and `inlineDecryptBackend` is the `DecryptBackend` the engine uses; a worker backend replaces it without touching callers). Plaintext UTF-8 JSON `{v:1,t:"text"|"photo"|"file"|"voice"|"call"|"profile"|"meta"|"member_add",...}`, padded: append 0x80 then zeros to multiple of 256 B.

**Media:** per file random 32 B key K + 8 B noncePrefix; 64 KiB chunks; chunk i `nonce=noncePrefix||u32(i)`, `AAD="media-v1"||u32(i)||final(1B)` (STREAM; blocks truncation/reorder). Ciphertext to `/api/media`; message carries `{mediaId,K,noncePrefix,ctSha256,mime,size,w,h|duration,waveform[64],thumb}`; thumb = JPEG <=32 px, <= 3000 base64 chars (about 2 KB), inside encrypted message.

**Invite/pairing:** invite = `inviteId(16)||secret(16)||fpPrefix(16 = first 16 B of inviter fp)`, base64url. Link `https://host/j#<code>` (fragment never reaches server); QR = same link. Server stores only inviteId (chat, creator, expiry, uses). Invitee: fetch inviter bundle; check fp prefix (mismatch = hard stop); join with `proof=HMAC(secret,"join-v1"||inviteId||chatId||fp_invitee)`. Inviter verifies proof, sends SKDs and signed `member_add{fp}`; group members trust joiner via inviter's vouch. In a group ANY active member may invite and vouch (not only the admin); a vouch counts only from a signer we verified ourselves, for a member the server says that signer invited, in that chat (docs/CLIENT-ENGINE.md section 7). A registered user can also enter a link/code or scan a QR on the New chat screen. Direct invites single-use (creator only), group invites multi-use, both revocable (by their creator, the chat admin or a server admin); lifetime 30 d (server default and maximum; the client always asks for 30 d).

**Safety number:** `SHA-512("sn-v1"||min(fpA,fpB)||max(fpA,fpB))`, first 30 B, each 5 B -> decimal mod 1e10 -> 12 groups of 5 digits; QR compare. Invite-paired chats auto "Verified". IK change of contact -> blocking banner, nothing sent until accepted.

**At rest:** random 32 B LDK encrypts local SQLite + raw-byte secrets (CK, skipped MKs); LDK wrapped by non-extractable AES-GCM device key in IndexedDB (defence in depth only). Optional app-lock passphrase (PBKDF2-SHA256 600k iter; a 6-digit PIN uses 1,000,000), salt 16, wraps LDK; an optional local-only passkey (WebAuthn PRF, passphrase lock only, not PIN) wraps the same LDK a second time (PROTOCOL.md 10.1, SECURITY.md). IK/SPK privates non-extractable. `navigator.storage.persist()` after onboarding.

**Server sees:** account ids, device pubkeys, membership graph, timestamps, padded sizes, media sizes, delivered/read cursors, connection times, IPs (not logged by default), push endpoints (opt-in), TURN usage. Never: plaintext, names, titles, keys.

**Correctness gate (mandatory):** `backend/internal/e2eref` = independent Go implementation with injectable ephemeral keys; emits `docs/PROTOCOL-vectors.json` (chain n=0..5, skip 2000, message encrypt fixed keys/ids, SKD fixed E, media chunks incl. final, fp, safety number, proof HMAC, padding). TS must match byte-for-byte; TS output decryptable by Go and vice versa. Signatures randomised -> only verify passes. Plus RFC 5869 HKDF vectors, NIST P-256 ECDH vector. fast-check properties: roundtrip; any bit flip rejected; wrong chatId/clientMsgId/senderDev rejected; out-of-order within 2000 ok, beyond rejected; replay rejected; foreign-IK signature rejected; state serialisation roundtrip; removed member cannot decrypt after rotation.

## 3. Data model, sync, WebSocket
```
settings(key text pk, value bytea)
users(id, role 'admin'|'user', admin_label null, disabled_at, created_at, show_presence bool default true)
devices(id, user_id unique->users, identity_pub bytea, created_at, last_seen_day date, last_seen_at timestamptz null)   -- last_seen_at: ADR-003, minute precision
signed_prekeys(device_id, key_id int, pub, sig, created_at, pk(device_id,key_id))
sessions(token_hash bytea pk, device_id, created_at, expires_at)   -- sliding 90d
invites(id bytea(16) pk, kind 'chat'|'registration', chat_id null, created_by, expires_at, max_uses, uses, revoked_at)
chats(id, kind 'direct'|'group', created_at, last_seq bigint default 0)
chat_members(chat_id, user_id, role, joined_seq, join_proof, invited_by, delivered_seq default 0, read_seq default 0, left_at, pk(chat_id,user_id))
messages(chat_id, seq bigint, sender_device_id, client_msg_id uuid, envelope bytea, created_at, pk(chat_id,seq), unique(sender_device_id,client_msg_id))
device_messages(id bigserial pk, recipient_device_id, sender_device_id, chat_id, payload bytea, created_at)  -- SKDs, deleted on ack
media(id, chat_id, uploader_device_id, size, created_at, complete)   -- blobs /data/media/ab/cd/<id>
push_subscriptions(device_id pk, endpoint, p256dh, auth, created_at)
```
- **Send:** one tx: `UPDATE chats SET last_seq=last_seq+1 ... RETURNING`, `INSERT messages ... ON CONFLICT (sender_device_id,client_msg_id) DO NOTHING`; on conflict rollback and return existing seq.
- **Retention:** hourly purge: delete messages with `seq <= min(delivered_seq of active members)` AND `created_at < now()-MESSAGE_RETENTION_DAYS` (default 30), plus media referenced only by purged messages.
- **Outbox:** encrypt once when entering outbox (consumes counter), store envelope, resend identical bytes until acked.
- **Ticks (own msgs):** clock = in outbox; 1 check = `sent` ack with seq; 2 grey = every other active member `delivered_seq >= seq`; 2 accent = any other member `read_seq >= seq`.
- **Delivered:** client acks after decrypt + commit to local SQLite (store-then-ack), max contiguous seq per chat; undecryptable msgs awaiting SKD still count as stored.
- **Read:** message in viewport + visible + chat open; debounce 300 ms.
- **Connect/catch-up:** WS auth by cookie + Origin check; client `hello{cursors:[[chatId,lastSeq]]}`; server sends pending `device_messages`, `chat_state` per chat, then `msgs` batches <=500 for chats with last_seq>cursor; client pulls `sync_more{chatId,afterSeq}`; only seq > joined_seq served; then live.
- **Reconnect:** backoff 0.5 s doubling to 30 s +-30% jitter; immediate on `online`/`visibilitychange`/`pageshow`; app ping 25 s; server drops idle 60 s. Gap (`msg.seq > lastSeq+1`) -> sync_more first.
- **WS frames:** JSON, binary as base64url, max 256 KB, rate limited. C->S: `hello, send{chatId,clientMsgId,envelope}, ack{chatId,deliveredSeq}, read{chatId,readSeq}, dm_ack{ids}, sync_more, send_dm{toDevice,chatId,payload}, call{toUser,callId,blob}, ping`. S->C: `welcome{serverTime,userId}, sent{clientMsgId,chatId,seq,ts}, msgs{chatId,items,hasMore}, msg, dm{id,from,chatId,payload}, receipt{chatId,userId,deliveredSeq,readSeq}, chat_state, member{chatId,op,userId,deviceBundle}, call, error{code,ref}, pong`.
- **REST:** `POST /api/register, /api/auth/challenge, /api/auth/login, /api/logout`; `GET /api/devices/{id}/bundle`, `PUT /api/prekeys`; `POST /api/chats, /api/invites`, `GET /api/invites/{id}`, `POST /api/invites/{id}/join`, `DELETE /api/chats/{id}/members/me`; `POST /api/media` (stream), `GET /api/media/{id}` (members only); `GET /api/turn`; `PUT/DELETE /api/push`; `/api/admin/*`.
- **Local store** (SQLite in Worker): chats, members, messages(chat_id,seq,client_msg_id,sender,ts,kind,body json,status), outbox, keys_state, skipped_keys, media_cache, fts.

## 4. Features
- **Accounts:** no email/password/handle. Register: client creates IK+SPK, posts bundle + invite id or setup token, gets session cookie (HttpOnly, Secure, SameSite=Strict, sliding 90 d). Re-login silent challenge-response `Sign(IK,"auth-v1"||origin||nonce32)` (nonce in memory 60 s). Display name/avatar only inside encrypted `profile` messages. One device per account in v1. Registration modes `invite` (default) | `open` | `closed`. First run: log prints one-time admin setup link (token hash in settings); `ADMIN_SETUP_TOKEN` env alternative.
- **Invite UX:** inviter: "New chat" -> (group name) -> QR + Share (navigator.share, fallback Copy) + Copy; chat shows "Waiting for someone to join", switches on join with toast. Invitee: opens link -> "Your name" -> "Start" -> in chat. "Have a code?" paste + QR scanner (jsQR, lazy). Short labels only; no explanatory text.
- **Photos:** default `createImageBitmap(file,{imageOrientation:"from-image"})` with manual EXIF fallback [V]; canvas <=1600 px long side, JPEG q0.8 (strips EXIF); 32 px thumb in message; albums up to 10. "Send as file": original bytes, one-line notice about location data. Undecodable HEIC -> file.
- **Files:** up to MAX_UPLOAD_MB (100); progress; tap to download+decrypt.
- **Voice:** hold-to-record or tap-to-lock; MediaRecorder `isTypeSupported` prefer `audio/webm;codecs=opus` else `audio/mp4`; 24 kbps mono, max 15 min; 64-bucket waveform; playback via `canPlayType`, lazy WASM decoder fallback [V].
- **Search (client-side, server blind):** SQLite-wasm in dedicated Worker, OPFS SAH-pool VFS, encrypted with sqlite3mc using LDK [V gate]. FTS5 `unicode61 remove_diacritics 2`, `prefix="2 3"`, external content; bm25 + snippet(); global + in-chat. Index written in batches in sync tx. Fallback: plain sqlite-wasm + in-memory MiniSearch over last 50k messages; never persist plaintext FTS file. Targets at 1M msgs: p95 <300 ms desktop, <1.5 s low-end Android.
- **Calls:** 1:1 audio/video. Caller makes random callKey, sends stored E2EE `call{callId,callKey,video}` message (also missed-call history). SDP/ICE as ephemeral `call` WS relays sealed AES-GCM under callKey (AAD=callId||seqNo), signed by IK (authenticates DTLS fingerprints). TURN REST creds `username=<expiry>:<random>`, `password=base64(HMAC-SHA1(TURN_SECRET,username))`, TTL 1 h. `iceTransportPolicy:"relay"` default. Ring timeout 45 s; getUserMedia from tap; `playsinline`; Wake Lock.
- **Notifications:** open app: WS. Background tab: title badge + Badging API. Closed: opt-in VAPID Web Push, empty payload, SW shows generic "New message" with collapsing tag; send only when user has no live connection, coalesce 1/60 s/user, TTL 24 h. Push off by default (leaks timing to Google/Apple). iOS needs 16.4+ installed PWA + tap permission. SW caches app shell.
- **Groups:** v1, up to 50 members, creator = admin, same protocol. No group calls.

## 5. Security checklist / threat model
Adversaries: state actor seizing/compelling server, passive/active network observer (DPI), malicious operator, confiscated phone, XSS, abuse.
- TLS required; UI refuses non-secure context; HSTS 1y.
- Headers: CSP `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; require-trusted-types-for 'script'`; nosniff; `Referrer-Policy: no-referrer`; COOP same-origin; `Permissions-Policy: camera=(self), microphone=(self), geolocation=()`.
- No third-party CDN/fonts/analytics; fonts are self-hosted only: the platform stack (SF on Apple devices) with Roboto Flex (variable, OFL-1.1, two woff2 in `web-ui/src/styles/fonts/`, ADR-014) for the rest; ban `dangerouslySetInnerHTML`; link-ify via text+`<a rel="noopener noreferrer">` nodes.
- Rate limits (per IP + device): auth 10/min/IP; invite lookup/join 20/min/IP + global failure circuit; register 5/h/IP; WS frames 30/s burst 60; uploads 20/min + 2 GB/user quota; body caps everywhere.
- Auth: random 256-bit session tokens stored as SHA-256; Origin checks on WS + state-changing requests; invites capped/expiring/revocable; admin can disable accounts and change registration mode.
- Metadata minimisation: no IP/UA access logs by default (`LOG_IPS=false`); `devices.last_seen_day` (day, admin screen) plus, since ADR-003, `devices.last_seen_at` (minute precision) which is shown ONLY to the peers of an active direct chat who both keep `users.show_presence` on (default on, reciprocal opt-out, enforced on the server; "typing..." for the same pairs, ephemeral, ADR-004); padding; retention purge; push opt-in; TURN relay-only. See `docs/decisions/ADR-003-presence.md`.
- Crypto: correctness gate; key-change blocking banner; every message signed; AAD binds server columns.
- Ops: pg_dump + media tar backup recipe (ciphertext+metadata only, still store encrypted); explicit volume names; never `down -v`; pin image digests in releases; nonroot; Postgres unexposed; coturn denies private peer ranges.
- Residual risks (documented): malicious server can serve malicious JS (web-app trust model); unlocked device seizure without app-lock; traffic analysis; domain blocking out of scope.

## 6. Frontend UX and performance
- **Layout:** <768 px single pane stack (list->chat) with 200 ms transform slide; >=768 px two panes. Sidebar width = CSS var, pointer-events drag (setPointerCapture, rAF-throttled), clamp 260-480 px, persisted in localStorage, double-click resets. Chat list sorted by last activity newest first; selected = accent bg; hover = lighter bg under `@media (hover:hover)`; reorders animate with FLIP (transform only).
- **Message list:** bottom-anchored virtual list. Preferred virtua `VList` reverse+shift under preact/compat [V spike in S4]; fallback hand-rolled windowing with ResizeObserver height cache + scroll anchoring on prepend. Initial 50 msgs, pages of 30 from local SQLite. Sticky date separators; "jump to bottom" with unread count.
- **Composer:** textarea autogrow (`field-sizing: content` else scrollHeight) up to 40% of visual viewport then scroll; send button morphs to mic when empty (scale/opacity 150 ms); Enter sends with fine pointer, newline on touch; `visualViewport` keeps composer above keyboard; `env(safe-area-inset-bottom)`; per-chat drafts.
- **Animation:** transform/opacity only, 150-220 ms ease-out; new messages slide up 8 px + fade; `prefers-reduced-motion` disables; no blur on lists; `content-visibility:auto` on chat-list rows.
- **Budgets:** main entry <=200 KB gzip JS (110 until 2026-12-09); sqlite worker lazy after first paint; first paint <1.5 s on Moto-G-class (4x CPU throttle Lighthouse in CI); 60 fps scrolling over 10k messages; decrypt/verify in batches of 100, off the main thread in a lazy module worker with inline fallback (`web-ui/src/sync/worker-backend.ts`, CLIENT-ENGINE.md "Receive"), with time-budgeted yielding between batches and a "Catching up" strip above 200 outstanding messages; see also `docs/UX.md` "Performance notes for weak devices".
- **Vite:** `build.target ["es2020","chrome109","safari16.4","firefox115"]`; no legacy plugin; floor Android 7 (updated Chrome/WebView ~119) and iOS 16.4; hashed assets; br+gzip precompressed at build time (`web-ui/scripts/precompress.mjs`, run by `npm run build`) and served by the Go server (`backend/internal/webui`).
- **Service Worker:** handwritten, precache shell, push, notificationclick focus/open.
- **i18n:** keys in `src/i18n/*.json`, ICU-lite plurals, CSS logical properties (RTL-ready).

## 7. Staged plan (review mandatory where noted)
- **S1 Skeleton (serial, first).** Owns root files, `backend/cmd`, `internal/{config,db,webui}`, minimal web-ui shell, Dockerfile, compose, deploy/, workflows, README skeleton, CLAUDE.md. Accept: `docker compose up` serves shell over HTTPS (local Caddy internal CA); `/healthz` ok; migrations run; volume test (insert row, `down && up --force-recreate`, row persists); CI green; test tag publishes multi-arch to GHCR. Review mandatory.
- **S2 Crypto core (parallel with S3).** Owns `web-ui/src/crypto/**`, `backend/internal/e2eref/**`, `docs/PROTOCOL.md`, vectors. Pure TS. Accept: vectors match, property tests pass, Go<->TS interop both directions. Review mandatory.
- **S3 Backend auth/chats/sync (parallel with S2).** Owns `backend/internal/{store,auth,api,ws,hub,ratelimit,admin}`, migrations 0002-0009. Accept: Postgres integration tests: register/login/setup token, invite modes, idempotent send under concurrency (100 goroutines same clientMsgId -> one row; parallel senders gap-free seq), sync paging, cursors/receipts fan-out, device_messages ack, retention purge, rate limits. Review mandatory.
- **S4 Frontend core + sync (after S2,S3).** Owns `web-ui/src/{app,ui,sync,store,features/{onboarding,chats,messages,composer,settings,admin}}`, `web-ui/e2e/**`. Scope: onboarding, invite/join, chat list, layout, composer, virtual list, outbox, ticks, groups, safety number screen, key-change banner. Accept: Playwright two-client scenarios (section 8) green on Chromium+WebKit; Lighthouse budget. Review mandatory.
- **S5 Media, S6 Search, S7 Calls+coturn (parallel after S4)** with strict ownership: each owns only its `features/<x>` and backend package (`media` / none / `turn`+`deploy/turnserver.conf.tmpl`). Migration numbers: S5 0010-0019, S7 0020-0029. Shared files (`sync/protocol.ts`, `messages/MessageBubble.tsx`, `store/schema.sql`, `api/router.go`) change only via small additive edits merged by orchestrator one at a time. S5 accept: photo size + EXIF-stripped tests, chunk tamper rejected, upload limits, voice record/play in Chromium+WebKit (fake device), quota. S6 accept: 1M benchmark meets targets, OPFS DB not plaintext (byte scan), ranking tests; blocked by sqlite3mc check. S7 accept: two Playwright clients with fake media connect relay-only via coturn container, tampered SDP signature rejected, TURN creds expire; review mandatory.
- **S8 Push + PWA (after S5).** Owns `web-ui/src/sw/**`, `backend/internal/push`. Accept: push only when offline, empty payload, installable, badge, settings toggle, unsubscribe on logout.
- **S9 Hardening + release (last).** Security header tests, CSP-violation e2e, rate-limit tests, load tests, backup/restore drill, README/SECURITY.md, threat-model review. Review mandatory (full security).

## 8. Test strategy
- Go: table-driven; `-race`; integration vs real Postgres (CI service / testcontainers-go), schema per test via template DB; WS tests with httptest + real clients; e2eref vectors + interop.
- Crypto: vectors + fast-check in vitest (Node WebCrypto), vectors also in Playwright Chromium+WebKit.
- Frontend unit (vitest + @testing-library/preact): composer autogrow, tick state machine, outbox retry, cursor math, sidebar clamp, i18n plurals, image resize maths.
- e2e (Playwright, real compose stack, contexts A/B): (1) invite->join->both "Verified"; (2) A sends while B offline: clock, then 1 check; B online gets messages in order; A sees 2 grey, then 2 accent after B opens chat; (3) A offline queues 5 msgs and reloads; outbox persists; reconnect no duplicates, order correct; (4) server restart mid-send no loss/dup; (5) B offline across 1200 msgs, catch-up pagination; (6) dropped WS frame/gap triggers sync_more; (7) group: member removed, rotation, removed member cannot read new msgs; (8) key-change banner; (9) WebKit + mobile viewport + CPU-throttled smoke.
- Load (Go `backend/cmd/loadgen` + k6 for WS): seed 1M msgs/200 chats/50 users; send p95 <50 ms at 200 msg/s; catch-up 100k msgs for one chat <20 s; purge 1M <60 s. Client: 1M-row SQLite bench in Playwright for search and list memory.

## 9. Orchestrator rulings on adviser's user-decisions (user may overrule)
1. Lost/reset phone = lost account + history in v1 (one device/account). ACCEPTED for v1; "Link another device" by QR is first roadmap item. Flag to user in final report.
2. Server keeps ciphertext until all members received it + 30 days (configurable). ACCEPTED.
3. Domain name required for HTTPS; "behind own proxy" mode also documented. ACCEPTED.
4. UI languages at launch: English, Russian, Ukrainian (user writes ru/uk). RTL-ready CSS only.
Also decided: Android 7+ / iOS 16.4+ floor; groups <=50; push opt-in; relay-only calls default; no typing indicators (online / last seen for direct-chat peers was added later: ADR-003; "typing..." for the same pairs: ADR-004).

## 10. Researcher checks needed before dependent stage
- S1: real moneyfly files via `gh api`; current Go/Node/Postgres/Caddy/coturn tags.
- S4: virtua VList reverse+shift under preact/compat, size.
- S5: iOS/macOS Safari 16.4-18.3 playing `audio/webm;codecs=opus` Blob; smallest WASM webm-opus decoder; createImageBitmap EXIF on iOS 16/17.
- S6: maintained SQLite3MultipleCiphers WASM with OPFS SAH-pool + FTS5; gzip size, licence.
- S8: webpush-go maintenance + RFC 8291 aes128gcm support.
