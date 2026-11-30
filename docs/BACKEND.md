# Backend API reference (S3)

Source of truth for the design is `ARCHITECTURE.md`; this file documents what the server actually implements.
The server is blind: envelopes, DM payloads, call blobs and invite proofs are opaque bytes. It validates only sizes,
the envelope version byte (`0x01`) and public-key signatures it needs for auth.

## Conventions
- JSON everywhere. **Binary fields are base64url without padding.** UUIDs are lower-case text (device, user, chat, client message ids). Invite ids are 16 raw bytes, base64url.
- Errors: `{"error":"<code>"}` with an HTTP status. Codes: `bad_request`, `bad_signature`, `unauthorized`, `forbidden`, `not_found`, `conflict`, `origin_denied`, `rate_limited`, `try_later`, `too_large`, `invalid_setup_token`, `invite_required`, `invite_invalid`, `registration_closed`, `users_limit`, `already_member`, `chat_full`, `disabled`, `invalid_credentials`, `turn_disabled`, `cannot_disable_self`, `last_admin`, `deleted`, `not_group`, `internal`.
- Session: cookie `sid` = 32 random bytes (base64url); DB stores `SHA-256(token)`. `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=90d`, sliding (expiry and cookie refreshed at most once per hour). `Secure` is always set (also behind a TLS proxy); `INSECURE_COOKIES=true` drops it for plain-HTTP dev.
- **Origin check**: every non-GET/HEAD/OPTIONS `/api/*` request and the WS upgrade must carry `Origin` whose host equals the request `Host` (scheme ignored: TLS terminates at the proxy) or is listed in `ALLOWED_ORIGINS`. Missing/`null`/foreign Origin: `403 origin_denied`.
- Bodies are capped at 16 KiB (`413 too_large`). `Cache-Control: no-store` on API responses. Unknown `/api/*` paths return `404 not_found` JSON.
- Rate limits (token buckets, in memory): auth challenge+login 10/min/IP; register 5/h/IP; invite lookup/join 20/min/IP plus a global failure circuit (200 failed invite attempts in 1 min opens it for 1 min: `429 try_later`); authenticated REST 20/s burst 40 per device; WS frames 30/s burst 60 per connection (`error rate_limited`, closes after 100 violations); `sync_more` has its own 500/s bucket. Client IP: the right-most `X-Forwarded-For` entry is used only when the direct peer is loopback or private (RFC1918, unique-local, docker bridge) - `TRUST_PROXY` unset = auto; `TRUST_PROXY=true|false` forces it. A public peer's header is ignored. `TRUST_CF_CONNECTING_IP=true` (Cloudflare Tunnel mode) makes a valid `CF-Connecting-IP` win over `X-Forwarded-For`, under the same peer rule (`api.ClientIPCF`; table-tested with realistic cloudflared header sets in `TestClientIPCloudflareTunnel`). Cloudflare appends the connecting IP to `X-Forwarded-For` (`spoof, client`), so the right-most rule yields the client, but nothing guarantees cloudflared adds no hop after it; the dedicated header does not depend on that. WebSocket upgrades are limited to 30/min/IP; `hello` to 2 per 30 s window (burst 2) per connection; at most 5 concurrent WS connections per user (the oldest is dropped when a 6th registers). The chosen address is validated as an IP (a header value that is not one is replaced by the peer address) and IPv6 addresses are keyed by their /64 prefix, so rotating the interface id does not yield fresh buckets; each limiter holds at most 100 000 keys (when full after a GC pass, requests from NEW keys are refused and a warning without any address is logged at most once a minute). Message bytes: `send` and `send_dm` payloads draw from a per-DEVICE token bucket shared by all of the device's connections (`SEND_MB_PER_HOUR`, default 32, refill per hour; `SEND_BURST_MB`, default 16): over budget the frame is answered with `error rate_limited` (`ref` = `clientMsgId` / the frame `ref`) and nothing is stored; the web client keeps the message in its outbox and retries every 3 s. JSON request bodies must arrive within 15 s (`400 bad_request` otherwise; media uploads have their own idle deadline). IPs are never logged (`LOG_IPS=false`; the server logs no IPs at all).

## Environment (read in `cmd/server`)
`ADMIN_SETUP_TOKEN` (a stale generated token hash is deleted at start when set), `PUBLIC_URL` / `DOMAIN` (setup link), `ALLOWED_ORIGINS` (comma list), `INSECURE_COOKIES`, `TRUST_PROXY`, `TRUST_CF_CONNECTING_IP`, `TURN_SECRET`, `TURN_URLS` (comma list), `SEND_MB_PER_HOUR` / `SEND_BURST_MB` (per-device WebSocket payload budget, integers 1..100000, defaults 32 / 16), `STUN_URLS` (optional, comma list of `stun:`/`stuns:host[:port]`, at most 4, validated at start; calls without TURN, see CALLS.md), plus existing `REGISTRATION_MODE`, `MESSAGE_RETENTION_DAYS`, `LOG_IPS`.

## Accounts and auth
**First run.** While no admin exists the server generates a fresh one-time token at every start (SHA-256 stored in `settings.setup_token_hash`, previous one replaced) and logs `https://<host>/setup#<token>`. With `ADMIN_SETUP_TOKEN` set nothing is generated; that value is the token (valid only while no admin exists). The token works in any registration mode, creates the admin and is deleted/invalidated by the first admin registration.

`POST /api/register` body:
```json
{"deviceId":"<uuid>","identityPub":"<65B raw P-256>","spk":{"keyId":1,"pub":"<65B>","sig":"<64B>"},
 "inviteId":"<16B>"?, "setupToken":"<string>"?}
```
Checks: `identityPub` on curve; `spk.sig` = ECDSA-P256-SHA256 (r||s) over `"spk-v1"||deviceId(16)||keyId(u32 BE)||spk.pub` by the identity key (also proves key possession). Mode `invite` (default): needs `inviteId` of a live registration **or chat** invite (one use is consumed atomically; a chat invite redeemed here is not consumed again at join); `open`: no invite; `closed`: only `setupToken`. Mode = admin setting, falling back to `REGISTRATION_MODE`. `201 {"userId","deviceId","role"}` + session cookie. Errors: 400 `bad_request|bad_signature`, 403 `registration_closed|invite_required|invite_invalid|invalid_setup_token|users_limit` (`MAX_USERS` reached; 0 = unlimited; disabled accounts do not count), 409 `conflict`, 429.

`POST /api/auth/challenge` `{"deviceId"}` -> `200 {"nonce":"<32B>","expiresInSec":60}` (nonce kept in memory, single use, issued for any well-formed id so unknown devices are indistinguishable).
`POST /api/auth/login` `{"deviceId","nonce","sig"}`; `sig` = ECDSA P1363 over `"auth-v1"||origin||nonce` where `origin` is the exact `Origin` header bytes. `200 {"userId","deviceId"}` + cookie. Any failure (unknown device, bad/replayed/expired nonce or sig): `401 invalid_credentials`; disabled account (after a valid signature): `403 disabled`.
`POST /api/logout` -> 204, session deleted, cookie cleared, WS connections of the user closed.
`GET /api/me` -> `{"userId","deviceId","role"}`.

`DELETE /api/me` (auth, same Origin check and per-device rate limit as other mutations) -> `204`, session cookie cleared. Self-service account deletion (for example after the app-lock passphrase is lost: one device per account, no key backup). One transaction: the user leaves every active chat through the same code as `DELETE /api/chats/{id}/members/me` (left_at, own invites revoked, redemptions forgotten, longest-standing member promoted if the last group admin leaves); all other invites the user created are revoked; sessions, push subscriptions and queued to-device messages are deleted; `users.disabled_at` and `users.deleted_at` (migration `0031_user_deleted.sql`) are set, so the account no longer counts towards `MAX_USERS` and login after a valid signature returns `403 disabled` (unknown devices still get `401 invalid_credentials`). After commit live WebSockets of the user are closed and `member{op:"leave"}` (+ `member{op:"promoted"}`) goes to the remaining members. Errors: `400 last_admin` if the caller is the last enabled admin (nothing changes); `401` if the session is already gone (a second or concurrent delete). Concurrent deletes of one user serialise on the user row (one `204`, the rest `401`); deletes of admins additionally serialise on an advisory lock, so two admins cannot delete each other and leave none. Messages, media and other ciphertext of the user's chats are NOT deleted here: the retention job removes them (chats without an active member after the retention window, messages once delivered and older than the window); the deleted user row stays.

`GET /api/devices/{id}/bundle` -> `{"deviceId","userId","identityPub","spk":{"keyId","pub","sig"}}` (latest prekey). Allowed for the owner or a user sharing an active chat with the device's owner; otherwise `404` (no existence leak).
`PUT /api/prekeys` `{"spk":{...}}` -> 204 (signature checked; reused `keyId` -> 409). Prekeys superseded for >30 days are purged.

## Chats and invites
- `POST /api/chats` `{"kind":"direct"|"group"}` -> `201 {"chatId","kind"}`; creator is member with role `admin`.
- `POST /api/invites` `{"id":"<16B>","chatId","expiresInSec"?}` -> `201 {"id","chatId","expiresAt"}`. Client picks the id (the secret stays in the URL fragment). Permission: in a GROUP every ACTIVE member may invite (multi-use, up to 50 uses); in a DIRECT chat only its creator (`admin`), single use. Not a member, left or removed -> 404; a direct-chat member who is not the creator -> 403; disabled/deleted accounts have no session (401). Default TTL 30 d (the client always asks for 30 d), max 30 d. 409 id exists. Chat invites only: registration invites stay server-admin only (`POST /api/admin/invites`). Removing members, renaming and the rest of the group administration stay with the chat `admin`. A chat invite redeemed by a person without an account registers them while the registration mode is `invite` (`MAX_USERS` still applies), so members can bring new people onto the server (SECURITY.md).
- `GET /api/invites/{id}` (no auth, per-IP limited + circuit) -> `{"id","kind","chatId","createdBy","expiresAt","maxUses","uses","chatKind","inviter":<bundle>}` or `404 invite_invalid` (expired, revoked, exhausted, unknown and "creator is admin-disabled" are indistinguishable). An invite whose creator is disabled is dead for lookup, join and registration until the creator is re-enabled (nothing is deleted).
- `POST /api/invites/{id}/join` (auth) `{"proof":"<32B>"}` -> `200 {"chat":<chat_state>,"inviter":<bundle>}`. Atomic: consumes one use (race-safe single-use), enforces capacity (direct 2, group 50), sets `joined_seq = chat.last_seq` and `delivered_seq = read_seq = joined_seq` (so a new member never blocks retention for messages it can never see). The invite's creator must still be an active member (else `invite_invalid`); rejoining resets the role to `member`. `join_proof` is stored as-is (the server cannot verify it; the inviter does). Errors: 404 `invite_invalid`, 409 `chat_full|already_member`. Side effects: `member{op:"join"}` to the other active members, `chat_state` to the joiner's connections.
- `GET /api/invites` (auth, per-device REST limit) -> `{"invites":[{"id","kind":"chat"|"registration","chatId"|null,"createdAt","expiresAt","maxUses","uses"}]}`: the caller's OWN live invites only (not revoked, not expired, `uses < maxUses`), newest first, hard cap 200. Registration invites appear for the admin who created them. Never other users' invites and never a secret (the server does not have it).
- `DELETE /api/invites/{id}` -> 204; creator (also for registration invites), the chat's admin, or a server admin; else 404.
- `DELETE /api/chats/{id}/members/me` -> 204 (404 if not an active member). Sets `left_at`; revokes the invites the leaver created for the chat and forgets their redemptions (a rejoin must consume a use again); if the last group admin leaves, the longest-standing active member is promoted (`member{op:"promoted",userId}`). `member{op:"leave"}` goes to remaining members and the leaver's connections.
- `DELETE /api/chats/{id}/members/{userId}` (remove member) -> 204. Chat admin only (403), group chats only (400 `not_group`), not self (400, use `me`), target must be an active member (404). Same effects as leave on the target (left_at, invites revoked); pushes `member{op:"removed",userId}` to the remaining members and `removed{chatId}` to the removed user's connections. Delivery stops immediately (fan-out is computed from the DB); the removed user gets `not_member` on send/sync/ack and no longer holds back retention. Senders must rotate sender keys client-side. A left member can no longer send, read, ack or receive. An empty chat is deleted by the retention job after the retention window. Re-joining via a new invite resets `joined_seq`.
- `GET /api/turn` (auth) -> `{"username":"<expiry>:<rand>","password":"base64(HMAC-SHA1(TURN_SECRET,username))","ttl":3600,"urls":[...]}`; `404 turn_disabled` without `TURN_SECRET` and without `STUN_URLS`. With `STUN_URLS` set and `TURN_SECRET` empty (STUN-only) it answers `{"urls":[<stun urls>],"username":"","password":"","ttl":3600,"direct":true}`; with `TURN_SECRET` set `STUN_URLS` is ignored (no `direct` field). Same auth and rate limits; nothing is logged.

## Presence (ADR-003)
- `GET /api/me` also returns `"showPresence":bool` (the caller's own setting).
- `PUT /api/me/presence` `{"show":bool}` -> 204 (same Origin check and per-device rate limit as other mutations; `400` without `show`). Changing it pushes a `presence` frame to the caller's direct-chat peers who show presence (hide -> `online:false,lastSeenAt:null`).
- `GET /api/presence` (auth, per-device REST limit) -> `{"peers":[{"userId","online":bool,"lastSeenAt":<RFC3339, minute precision>|null}]}`: every ACTIVE direct-chat peer (both active members, both enabled) who shows presence, provided the caller shows presence too. A caller with `show_presence=false` always gets `{"peers":[]}`; peers who hide are omitted. Group co-members, strangers, admins and left/removed peers never appear. `online` = the user has at least one live WebSocket (hub, memory only).
- WS `presence` frame (S -> C): `{"t":"presence","userId","online":bool,"lastSeenAt":<RFC3339>|null}`. Sent only to ONLINE direct-chat peers who may see the subject and show presence themselves (never to a viewer who hides, never broadcast, never as Web Push): when the subject's first connection opens, 5 s after the last one closed (a reconnect inside that window cancels it), and when the subject toggles the setting. Frames about one user are coalesced to at most one burst per 3 s (the latest state wins). Fan-out is capped at 1000 peers. `devices.last_seen_at` is written when a connection closes and at most once per 60 s per device while connected (in-memory throttle). Nothing here is logged.
- Migration `0032_presence.sql`: `users.show_presence boolean not null default true`, `devices.last_seen_at timestamptz null`.

## Admin (`role=admin` only, else 403)
- `GET /api/admin/users` -> `{"users":[{"id","role","deviceId","label","disabledAt","deletedAt","createdAt","lastSeenDay"}]}`
- `PUT /api/admin/users/{id}` `{"disabled":bool}` -> 204. Disabling deletes sessions and drops live WS; an admin cannot disable self (400). Disabling the last enabled admin is refused: `400 last_admin` (admin removals, this and `DELETE /api/me`, serialise on one advisory lock). Re-enabling a self-deleted account (`deletedAt` set) is refused: `409 deleted`.
- `GET|PUT /api/admin/registration` `{"mode":"invite|open|closed"}` -> `{"mode"}`
- `POST /api/admin/invites` `{"id":"<16B>","expiresInSec"?(default and max 30 d),"maxUses"?(1..100, default 1)}` -> 201: registration invite.

## WebSocket `GET /ws`
Auth by cookie + Origin before upgrade (`401`/`403` as plain HTTP). Text frames only, JSON, `t` = frame type; max frame **256 KiB** (larger: close 1009). Decoded limits: envelope 74 B..64 KiB (first byte must be `0x01`), DM payload 64 KiB, call blob 32 KiB. Every client frame may carry `ref` (echoed in `error`; for `send`, `ref` defaults to `clientMsgId`). The server drops a connection silent for 60 s (close 1008 `idle`); any frame, e.g. `ping`, resets the timer. Binary frames: close 1003.

Client frames must be preceded by `hello` (otherwise `error not_ready`), except `ping`. A connection that has not sent its first `hello` 15 s after the upgrade is closed with 1008 (pings do not extend this; also reaps silent sockets that are not yet counted against the 5-per-user cap).

| C -> S | Fields | Notes |
|---|---|---|
| `hello` | `cursors:[[chatId,lastSeq],...]` | registers the connection and runs catch-up (below). The first `hello` registers first, then re-validates the session (logout/disable between upgrade and hello): a revoked session is closed with 1008 and gets no state |
| `send` | `chatId, clientMsgId(uuid), envelope` | tx: seq = `last_seq+1`, insert, idempotent on `(sender_device_id, client_msg_id)` |
| `ack` | `chatId, deliveredSeq` | delivered cursor |
| `read` | `chatId, readSeq` | read cursor (also raises delivered) |
| `dm_ack` | `ids:[int]` | deletes own `device_messages` |
| `sync_more` | `chatId, afterSeq` | next page |
| `send_dm` | `toDevice, chatId, payload` | stored until acked; both ends must be active members of `chatId`; max 1000 pending per recipient (`queue_full`); no success frame (errors only) |
| `call` | `toUser, callId(<=64), blob` | ephemeral relay, never stored; sender and `toUser` must share an active chat (`forbidden`); offline peer = silently dropped (no presence leak) |
| `ping` | | -> `pong` |

| S -> C | Fields |
|---|---|
| `welcome` | `serverTime(ms), userId, deviceId` |
| `sent` | `clientMsgId, chatId, seq, ts(ms)` (also for idempotent retries; no second fan-out) |
| `msgs` | `chatId, items:[{seq,from(deviceId),clientMsgId,envelope,ts}], hasMore` (<=500 items and ~1 MiB envelope bytes per frame) |
| `msg` | `chatId, seq, from, clientMsgId, envelope, ts` (live; sent to all other active members and the sender's other connections) |
| `dm` | `id, from(deviceId), chatId, payload` |
| `receipt` | `chatId, userId, deliveredSeq, readSeq` (only when a cursor actually advanced; sent to all active members incl. the actor's connections) |
| `chat_state` | `chatId, kind, lastSeq, joinedSeq(own), members:[{userId,deviceId,identityPub,role,joinedSeq,deliveredSeq,readSeq,joinProof?,invitedBy?,left}]` |
| `removed` | `chatId` (you were removed by the admin) |
| `member` | `chatId, op:"join"\|"leave"\|"removed"\|"promoted", userId, deviceBundle?, joinProof?, invitedBy?` |
| `call` | `fromUser, fromDevice, callId, blob` |
| `presence` | `userId, online, lastSeenAt\|null` (see Presence above) |
| `error` | `code, ref?` : `bad_frame, bad_request, not_ready, unknown_frame, not_member, conflict, too_large, invalid_cursor, queue_full, forbidden, rate_limited, internal` |
| `pong` | |

**Connect / catch-up.** On `hello` the connection is registered in the hub first (nothing is missed), then the server sends, in order: pending `dm` frames (oldest first, up to 2000), one `chat_state` per active chat, then for each chat with `lastSeq > max(cursor, joinedSeq)` the first `msgs` page. The client pulls the rest with `sync_more{chatId, afterSeq}` until `hasMore=false`. Only `seq > joined_seq` is ever served. Because registration precedes the queries, a live `msg` can arrive before/duplicate catch-up items: **clients must dedupe by `(chatId, seq)` and, on a gap (`seq > lastSeq+1`), call `sync_more`.** Live fan-out (`msg`, `receipt`) goes only to members with `joined_seq < seq`, so a join racing a send never leaks message N to the joiner. Live fan-out for one chat is serialised in commit order (per-chat lock), so gaps only occur after drops.

**Cursors.** `ack`/`read` only raise values; lower values are ignored without a receipt; a value above the chat's `last_seq` is `error invalid_cursor`; non-members get `not_member`. Tick math is the client's: for a message with `seq`, ignore members whose `joinedSeq >= seq` (their cursors were initialised to `joinedSeq`).

**Slow consumers.** Each connection has a bounded queue (256 frames). A full queue closes the connection (never blocks other users); the client reconnects and resyncs from its cursors.

## Retention (hourly, `store.Purge`)
Deletes messages with `seq <= min(delivered_seq of active members)` **and** `created_at < now - MESSAGE_RETENTION_DAYS`; undelivered messages are never deleted. Also: chats with no active member (after the window), `device_messages` older than the window, expired sessions, dead invites (>30 d), superseded prekeys (>30 d). A deleted account is just a disabled user to the purge (its chats have no active member, so they go after the window). Media purge is added with the media tables in S5 (not part of S3).

## Schema
Migrations `0002_accounts` (settings, users, devices, signed_prekeys, sessions), `0003_chats`, `0004_invites` (+`invite_redemptions`), `0005_messages` (+`device_messages`). `media` and `push_subscriptions` are created by S5/S8 migrations (0010+). 0006-0009 are unused. `0032_presence` adds `users.show_presence` and `devices.last_seen_at`.

## Load tool
`go run ./cmd/loadgen -dsn postgres://.../postgres -messages 100000 -rate 200 -secs 10` creates and drops its own database, seeds N messages, times a full WS catch-up, then measures send->`sent` latency.
