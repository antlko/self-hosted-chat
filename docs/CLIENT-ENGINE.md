# Client engine (S4a): public API for the UI

Headless, framework-free TypeScript in `web-ui/src/{engine,api,sync,store,session}`. The UI imports from
`web-ui/src/engine` (`import { Engine, MemoryStore, openIdbStore, ... } from '../engine'`) and never touches crypto, REST or
WebSocket frames. Crypto (`web-ui/src/crypto`) is used as-is. Design background: `ARCHITECTURE.md`, `PROTOCOL.md`,
`BACKEND.md`; storage decision: `decisions/ADR-001-local-store.md`.

## 1. Quick start

```ts
const store = await openIdbStore('chat');            // or new MemoryStore()
const engine = await Engine.create({ store });      // browser: same-origin fetch / WebSocket / window events by default

if (engine.sessionState === 'unregistered') {
  // /setup#<token>  -> { setupToken }       /j#<code> -> { inviteCode }
  await engine.onboard({ inviteCode, displayName: 'Ann' });   // throws EngineError('INVITE_FP_MISMATCH') on a bad fingerprint
} else if (engine.sessionState === 'locked') {
  await engine.unlock(passphrase);                           // EngineError('WRONG_PASSPHRASE')
}
await engine.start();                                        // login (silent) + websocket with backoff

engine.subscribe((type, payload) => { /* 'chats' | 'messages' | 'connection' | ... */ });
const list = engine.listChats();                             // sorted, newest activity first
const page = await engine.loadLatest(chatId, 50);            // { messages, hasMore }
await engine.sendText(chatId, 'hello');                      // resolves once sealed + persisted in the outbox
```

## 2. Lifecycle

| State (`engine.sessionState`) | Meaning | Next step |
|---|---|---|
| `unregistered` | no identity yet | `onboard()` |
| `locked` | app-lock enabled, LDK not in memory | `unlock(passphrase)` |
| `ready` | identity + LDK available | `start()` |

`Engine.create(opts)` opens the session from the store (no network). `start()` loads local state, runs silent re-login if the
cookie is gone (challenge-response; REST calls that get 401 also re-login once and retry), opens the websocket and keeps it
alive until `stop()`. `stop()` is idempotent and awaits in-flight frame handling; a new `Engine.create` on the same store
resumes exactly where the old one stopped (outbox is resent byte-identically). `lock()` stops and forgets the LDK.
`logoutAndWipe()` stops the engine, runs the `onWipe` hooks, calls `/api/logout` (best effort, 4 s cap) and clears the store (account is unrecoverable in v1). Settings, *Erase this device* (`src/app/erase.ts`) wraps it and also deletes everything the engine does not own (see SECURITY.md section 6).

`onboard({setupToken | inviteCode, displayName?})`:
* generates IK + SPK + device key + LDK (non-extractable keys), registers, calls `navigator.storage.persist()` (guarded);
* with an invite code it first does the unauthenticated lookup and the **fingerprint-prefix check: mismatch = hard stop**
  (`INVITE_FP_MISMATCH`, nothing registered/consumed). A chat invite then also joins the chat (returns `chatId`).
* a failed attempt keeps the generated keys (retry reuses them); if a previous attempt succeeded but its reply was lost, the
  409 is recovered through a login.

Browser vs tests: `baseUrl` (default `''`), `origin` (default `location.origin`, signed into the login challenge), `fetch`,
`webSocket` (factory), `env` (online / visibility / pageshow sources, default `browserEnv()`), `timers`, `now`, `random`.
Node tests inject a cookie-jar `fetch`, a `ws` based factory and `ManualEnv` (see `engine/integration/harness.ts`).

## 3. Engine API (`engine.ts`)

App-lock (do offer it at onboarding): `onboard({appLock:{passphrase}})`, `setAppLock({enabled, passphrase})`, `appLockStatus {enabled, locked}`. **Without app-lock the LDK is wrapped only by a device key stored beside the data, which protects against casual reads but not against someone with access to the unlocked profile.** With it, `lock()` stops the engine and clears chats/outbox/keys from memory; `unlock()` reloads.

Session: `sessionState`, `connectionState`, `me {userId, deviceId, role, fingerprint}`, `onboard`, `unlock`, `lock`,
`enableAppLock(pass)`, `disableAppLock(pass)`, `appLockEnabled`, `requestPersistence()`, `start`, `stop`, `reconnect`, `logoutAndWipe`,
`accountGone` (getter) and `deleteAccount()` (see section 15).

Chats: `listChats(): ChatSummary[]`, `getChat(id)`, `createChat('direct'|'group', name?)`, `createInvite(chatId, ttlSec?)`
(`{code, inviteId, expiresAt}`; link = `https://host/j#<code>`), `revokeInvite(code)`, `previewInvite(code)`, `joinWithInvite(code)`
(registered users), `leaveChat`, `removeMember(chatId, userId)` (group admin).

Trust: `acceptMember(chatId, userId)` (explicit trust for a new group member, see below), `getSafetyNumber(userId)` -> `{digits, qrPayload, trust, forPendingKey, fingerprint}`, `verifyContact(userId, scannedQr?)`
(returns false when the scanned payload differs), `acceptKeyChange(userId)`.

Messages: `sendText(chatId, text)` -> clientMsgId, `retrySend(id)`, `discardFailed(id)`, `loadLatest(chatId, n)`,
`loadBefore(chatId, seq, n)` -> `MessagePage {messages (ascending), hasMore}` (outbox messages are appended last, `seq: null`),
`setOpenChat(chatId|null)`, `reportViewed(chatId, seq)`, `setDraft(chatId, text)`.

Profile / calls: `getProfile`, `setProfile({name, avatar?})` (sent encrypted into every active chat), `sendCallSignal(toUser, callId, blob)`.

`subscribe((type, payload) => ...)` / `engine.events.on(type, cb)`.

Lock and the UI layer: lock clears UI-layer plaintext (decrypted media, previews, replies, search results, avatars cache, overlays) through `app/lockCleanup.ts` hooks (`onLock(fn)`; `lockGeneration()` lets async work that began before the lock drop its result). New UI caches that hold plaintext must register a hook. A tab that turns passive (another tab took over) runs the same cleanup.

## 4. Events (`EngineEvents`)

| Event | Payload | Use |
|---|---|---|
| `connection` | `{state: 'stopped'\|'connecting'\|'connected'\|'waiting', attempt, retryInMs?, failures, lastFailure}` | offline banner; `failures` / `lastFailure` are the connection diagnostic (section 15) |
| `session` | `{state}` | lock screen |
| `chats` | `{chatIds}` | re-read `listChats()`/`getChat()` (order, title, unread, preview, members, trust, blocked, draft) |
| `messages` | `{chatId, change: 'added'\|'updated'\|'status', seqs, clientMsgIds}` | refresh the open chat; `status` = ticks only |
| `stored` | `{chatId, messages}` | decrypted messages committed (same data as `onMessagesStored`): **search indexing hook** |
| `newMemberPending` | `{chatId, userId}` | a new group member waits for a vouch or `acceptMember` (also `MemberView.newMemberPending`) |
| `keyChange` | `{userId, chatIds}` | show the blocking banner |
| `removed` | `{chatId}` | removed by the admin |
| `accountGone` | `{reason: 'missing'\|'disabled'\|null}` | the server refuses this device for good: show the recovery screen (`null` = fine again) |
| `rotation` | `{chatId, reason, skId}` | diagnostics |
| `call` | `{fromUser, fromDevice, callId, blob}` | S7 signalling (opaque) |
| `presence` | `{userIds}` | presence of direct-chat peers changed, or the connection dropped (`presenceOf` then answers `undefined`); re-read with `presenceOf(userId)` |
| `error` | `{code, message, chatId?, ref?}` | non-fatal; never contains secrets |
| `profile` | `{userIds}` | a profile photo changed: a contact's (also reflected in `chats`) or the own one (`userIds` contains our userId; re-read `getProfile()`) |
| `deleted` | `{chatId, mode: 'me'\|'all', seqs, clientMsgIds, mediaIds}` | rows were turned into tombstones (local delete, or a valid received delete): forget their search entries and cached media, patch lists. Only for rows that really changed. (`messages` `updated` is emitted as well.) |

Events are coarse invalidations: re-query the engine (it keeps chat/member/contact/outbox state in memory; messages come from the store).

## 5. Views

`ChatSummary`: `chatId, kind, state ('active'|'left'|'removed'), name, title (group name or peer name from `profile` messages, null
if unknown yet), role, unread, lastActivityTs, lastMessage {kind, preview, ts, outgoing, status?}, members [{userId, name?, role,
left, self, trust ('verified'|'vouched'|'unverified'|'awaiting'|'rejected'|'self'), keyChanged}], waitingForJoin, blockedBy [userId], draft`.

`MessageView`: `key` (`chatId:seq` for stored messages, `pending:<clientMsgId>` while only in the outbox; it changes once when the seq is assigned; `clientMsgId` is a separate field and may legitimately repeat under another seq), `seq|null`, `senderUserId`, `outgoing`, `ts`, `kind`,
`body`, `state` (`'ok'|'pending-decrypt'|'failed'`, with `reason`), `status` (own messages), `failure`.

**Ticks** (`status`): `pending` clock (in outbox) -> `sent` 1 check -> `delivered` 2 grey (every eligible other member's
delivered_seq >= seq) -> `read` 2 accent (any eligible member's read_seq >= seq). Eligible = not me, not left, `joinedSeq < seq`.
`failed`: outbox item the server refused (code in `failure`). Pure function: `outgoingStatus()` in `sync/status.ts`.

**Message kinds** (`engine/body.ts`): `text`, `meta` (group name), `profile`, `member_add` (inviter's vouch), `call` are built;
`photo`/`file`/`voice` are typed only. Only `text/photo/file/voice/call` count for unread and previews; render `member_add`/`meta`/
`profile` as system lines or hide them. Messages that cannot be decrypted yet are `state: 'pending-decrypt'` (placeholder, no body);
they are retried automatically and flip to `ok`/`failed` with a `messages` `updated` event.

## 6. Read cursors

The UI reports what the user actually sees; the engine applies the rules: `setOpenChat(chatId)` when a chat is on screen,
`reportViewed(chatId, maxVisibleSeq)` from the viewport observer (call it freely). A read cursor is sent only if the app is visible
(`env.isVisible()`) and the chat is open, 300 ms after the last report (trailing debounce). `unread` drops accordingly. Delivered acks
are automatic (store-then-ack, coalesced ~100 ms).

## 7. Trust, safety number, key change

Levels: `verified` (invite-paired: invitee checked the fingerprint prefix, inviter checked the join proof, or user compared the
number), `vouched`, `unverified` (explicitly accepted by the user; direct chats fall back to it), `awaiting` (**every other group member
announced by the server starts here**: no sender key is sent to them and their messages stay `pending-decrypt`; UI: `newMemberPending`),
`rejected` (invalid proof / vouch mismatch).

**Vouch rule** (no server-claimed roles are ever used): a `member_add` message makes a member `vouched` only if its signer
is a contact at level `verified` (i.e. authenticated out of band: the inviter we checked by fingerprint prefix, a joiner whose join proof we
verified, or someone the user verified by safety number) and the fingerprint inside matches the key the server announced. When an inviter
verifies a joiner it vouches for the joiner AND lists the other trusted members (`others`), so a new member can authenticate existing
members without any manual step. Vouches that arrive before the member is announced are kept (persisted in settings `earlyVouches`).
Anything else (e.g. a ghost member injected by the server) stays `awaiting` until `acceptMember(chatId, userId)`.

**Vouches from ordinary members (members may invite).** The signer need not be the admin; the rule is the same plus these checks, all in
`ChatService.handleVouch/vouchOne/earlyFor`: the chat is a group; the envelope signature is verified against the signer's pinned key (before this
point); the signer is an ACTIVE member (a vouch from a member who left is ignored) and our contact at `verified`; the vouched member is active, its
server-announced `invitedBy` EQUALS the signer (a member cannot vouch for someone invited through somebody else's invite), and its announced device and
fingerprint match the vouch (else it is `rejected`, `VOUCH_MISMATCH`, only for the signer's own invitee); the signer cannot vouch for itself or for us.
`others` count only when the signer is OUR OWN inviter (`invitedBy` of our member record). Early vouches (member not yet announced) are bound to
`chatId:userId:voucher` and used only in that chat, only if the voucher is then the announced inviter, still an active member and still `verified`; at most 20
per voucher (200 in all); entries of the older, unbound format are dropped on load. Roles always come from the server and a vouch never changes one.
`applyMeta`: the group name is accepted from any verified member while we have none (our inviter hands it over) but an existing name changes only by the
server-role admin. Residual risks: (1) a hostile SERVER together with a verified member can still announce a ghost with `invitedBy` = that member
(the pre-existing admin-plus-server case, now for every verified member); (2) trust is only as transitive as `verified`: in a chain A -> B -> C -> D, A holds C as
`vouched`, so D (invited by C) stays `awaiting` for A until `acceptMember` or A verifies C; (3) `invitedBy` is server data, we cannot prove an invite was live.

If the server later announces another identity key for a member, `blockedBy` lists them, `keyChange` fires, `sendText` throws
`KEY_CHANGE_BLOCKED` (`error.data.userIds`) and already queued messages are held. `acceptKeyChange(userId)` pins the new key at
`unverified`, rotates our sender keys and resumes sending.

## 8. Errors

`EngineError.code`: `NOT_REGISTERED, ALREADY_REGISTERED, LOCKED, WRONG_PASSPHRASE, BAD_INVITE, INVITE_INVALID, INVITE_FP_MISMATCH,
ALREADY_MEMBER, CHAT_FULL, REGISTRATION_REJECTED, KEY_CHANGE_BLOCKED, CHAT_CLOSED, NOT_FOUND, NOT_ADMIN, NOT_GROUP, MESSAGE_TOO_LARGE,
BAD_ARGUMENT, AUTH, OFFLINE, SERVER, STORE, INTERNAL`. `data` carries non-secret details. REST failures inside the engine are mapped
to these; `ApiError` (status 0 = network) is internal.

## 9. Behaviour worth knowing

* **Rollback protection:** (1) while connected but not caught up (hello burst unfinished, cursor < server last seq, a pull in flight) new messages are queued UNSEALED (`outbox.unsealed`, body encrypted at rest) and sealed after catch-up, so a restored old chain is detected from our own messages on the server first; (2) a monotonic high-water mark per `(chat, skId)` is kept OUTSIDE the store (`highWater` option; default localStorage, else memory) and checked before every seal, so a restored store that is behind forces rotation even when sending offline. Supply a persistent `highWater` in the browser build.
* **Ordering:** per chat the outbox is sent in order; an item that is backed off (`rate_limited`/`internal`, `sendRetryMs`) blocks everything newer in the same chat (other chats continue). Frames already in flight when the error arrives cannot be recalled (pipelining, <= 64 unacked).
* **Back-pressure:** at most 2000 undecryptable-yet messages per chat are stored; beyond that, messages are NOT stored (the contiguous cursor and the delivered ack stop before them, nothing is lost) and are pulled again when the backlog drains.
* **Hostile-server hygiene:** receipts and chat_state cursors are clamped to the chat's last seq, chat_state with `joinedSeq > lastSeq` is ignored, a `hasMore` page without progress stops the pull (`SYNC_STALLED`, `ChatSummary.syncStalled`). A forged `removed`/`member leave` cannot be distinguished from a real one (no signature on server events): the chat then shows as closed.
* **Outbox:** `sendText` seals once (counter consumed), commits `outbox` row + advanced chain state in ONE store write, then the flush
  loop sends (<= 64 unacked, <= 25 frames/s, nothing before the hello burst is processed). Retransmission re-sends identical bytes with the
  same clientMsgId; the server answers `sent` idempotently. A UI "retry" for failed items is `retrySend`.
* **Receive:** `hello` carries contiguous cursors; pages (<= 500) are pulled with `sync_more`; decrypt+verify runs in batches of 100 through
  `DecryptBackend` (inline now; job/result are structured-cloneable for a Worker); each batch is committed, then acked. Gap (`seq > cursor+1`)
  -> `sync_more`. Dedupe by `(chatId, seq)`.
* **Keys:** per-chat sender chain; rotated on removal/leave/key change (mandatory), after 1000 messages or 7 days, and when our own
  messages on the server prove the local chain state was rolled back (restore from backup). SKDs travel via `send_dm`; receiver chains are keyed
  `(senderDevice, skId)` and the last 3 per sender are kept. The SKD rewind rule (`shouldInstallSkd`) is enforced.
* **SPK:** newest prekey older than 7 days is rotated (persist, then publish); retired private keys are deleted after 30 days. Policy via `spkPolicy`.
* **Memory:** chats/members/contacts/outbox live in memory; messages never (store queries); held dms <= 500; pending-decrypt per chat <= 2000.

## 10. Store interface

`store/types.ts` (`LocalStore`): atomic `apply(ops)`, point/range reads, `queryMessages`, `listPending`, `listOutbox`, secrets by prefix. Implementations:
`openIdbStore(name)`, `MemoryStore` (+ `snapshot()/fromSnapshot()` for restore tests). A conformance suite runs against both.

## 11. Tests and how to run them

```
cd web-ui && npm ci
npx vitest run                  # unit tests (store conformance x2, status machine, backoff, ws client, outbox idempotency, session, decrypt worker shape)
npx tsc --noEmit && npm run lint
npm run test:integration        # real Go backend + throwaway Postgres (docker); skipped with a message if docker or go is missing
```
The integration suite (`engine/integration/*.itest.ts`, one file per scenario) builds `backend/cmd/server` into a temp dir, starts ONE
`postgres:17-alpine` container (random loopback port, tmpfs data, no volumes, removed afterwards), creates a database per test file and runs 2-4
engines with in-memory stores against the binary. It never touches `chat_*` volumes or other containers.

## 12. Backend gaps and assumptions found (not patched)

1. `member{op:"join"}` carries no `joinedSeq`; the engine estimates it with the highest seq it has seen and corrects it on the next `chat_state`. Adding `joinedSeq` to the frame would remove the estimate.
2. No signal for "you were removed while offline": the engine probes chats missing from the hello burst with `sync_more` and treats `not_member` as removal. A `removed` replay (or a terminator frame for the hello burst) would be cleaner; today the end of the burst is detected with a `ping` sentinel whose `pong` is assumed to follow the burst.
3. Browsers cannot see a 401 on a websocket upgrade: the engine checks `GET /api/me` before each (re)connect and logs in silently when needed.
4. Dropping the *last* live frame is undetectable until the next frame or reconnect (no periodic last_seq heartbeat).
5. Rate limits shape the client: 30 frames/s (hence the client pacer), 5 registrations/h/IP, 30 websocket upgrades/min/IP.

## 13. Known limitations

* Message bodies, previews, drafts, profile and contact names are LDK-encrypted per record (ADR-001); ids/seq/timestamps/membership are not. Without app-lock the LDK itself is only device-key wrapped.
* Existing group members become trusted for a joiner only through the verified inviter's `others` vouch (or `acceptMember`); if the inviter is offline right after the join they stay `awaiting`.
* Messages sealed before a member joined but sent after the join cannot be read by that member (`REPLAY`, shown as `failed`).
* After a restore from backup, own messages that the backup lacks appear as `failed` placeholders (`OWN_UNKNOWN`): their content is not recoverable.
* The Worker decrypt backend, media kinds, search, calls and push are later stages; only the hooks/types exist.

## 14. Changes in round 2 (review fixes; all additive unless marked CHANGED)

**Types / options (`EngineOptions`)**: `highWater?: HighWaterStore` (default: separate IndexedDB database `hw`, else localStorage, else memory),
`locks?: LockProvider` (default: Web Locks; `MemoryLocks` for tests), `allowUnlockedSingleTab?: boolean` (UNSAFE with several tabs; tests/single-tab embeds), `maxPending?`, `sendRetryMs?`.
Exports: `MemoryLocks` (+ `revoke()` test hook), `WebLocksProvider`, `noLocks` (`engine/locks.ts`; `BroadcastLockProvider` was removed), `MemoryHighWater`, `IdbHighWater`, `LocalStorageHighWater` (`engine/highwater.ts`), `SealedStore` (`store/sealed.ts`).

**Engine API**
* `engine.tabState: 'active' | 'passive' | 'unsupported'` (CHANGED: gained `'unsupported'`) and event `tabState {state, lockMode: 'webLocks'|'memory'|'none'}`. The lock `engine:<userId>` is taken when a registered, unlocked engine opens
  (`create`/`onboard`/`unlock`/`start`) and released by `stop()`/`lock()`. **Passive** engines are read-only: `listChats/getChat/loadLatest/loadBefore/getSafetyNumber` work on the
  state loaded at open; every mutating call (`sendText`, `retrySend`, `discardFailed`, `createChat`, `createInvite`, `revokeInvite`, `joinWithInvite`, `leaveChat`, `removeMember`,
  `acceptMember`, `acceptKeyChange`, `verifyContact`, `setProfile`, `setDraft`) throws `EngineError('PASSIVE_TAB')`; `reportViewed` is ignored; `sendCallSignal` returns false; no socket is opened.
  When the active tab goes away the passive engine is promoted automatically: it reloads its state from the store, emits `tabState: active` and connects. UI: show a read-only banner on `passive`.
  **Without Web Locks** (not expected on iOS 16.4+/Android 7+ with updated browsers) the engine is `tabState: 'unsupported'`: read-only for good, mutating calls throw `PASSIVE_TAB` (`error.data.tabState === 'unsupported'`), no socket. `allowUnlockedSingleTab: true` makes it `active` without coordination and re-reads sender state from the store before every seal (unsafe with several tabs).
  **`engine.takeOver(): Promise<void>`** ("Use here"): makes THIS engine the active one without waiting. It aborts its own queued waiter, steals the lock (`navigator.locks.request(name, {steal: true})`; `LockProvider.steal`), so the previous holder's `onLost` fires (it turns passive at once, stops its socket, refuses in-flight seals and re-queues), then runs the same promotion as a normal hand-over (`session.refresh()`, reset key/message caches, reload from the store, activate, connect) before doing anything else. No-op when already active; concurrent calls share one run; a normal promotion in flight is awaited instead of stolen; `stop()` during a takeover releases the stolen lock. Rejects with `PASSIVE_TAB` when `tabState` is `'unsupported'` or the engine is not queued for the lock (stopped / locked). A failed promotion/takeover (steal refused, refresh/load threw) releases the lock and re-queues after 500 ms, so a later `takeOver()` still works. Residual window: the old tab learns about the steal asynchronously (Web Locks), so its writes in that instant are guarded by `applyActive` (tab state check) and, for counter reuse, by the durable sender high-water mark (`messages.ts` `sealInto`: the mark is written BEFORE the chain row is persisted, and a mark ahead of the stored chain forces a `'rollback'` rotation): a victim that issued a counter but lost its persist can never have that counter reused by the thief. This depends on the high-water store being shared across tabs (IndexedDB `hw` / localStorage). Not covered: the victim sealing, marking, persisting and sending within the few milliseconds before it hears of the steal while the thief has already loaded AND sealed the same counter.
  If the lock is lost (stolen/revoked) the engine turns `passive` immediately, stops its socket, in-flight seals refuse to apply/send, and it queues for the lock again. `stop()`/`lock()`/`logoutAndWipe()` first mark the engine passive, drain every in-flight chat task (seal, trySeal, rotate, distribute) and only then release the lock. Acquisition is a single shared in-flight promise, so create/onboard/unlock/start can overlap safely. High-water read -> seal -> write -> persist all run inside the chat mutex.
* New error code `PASSIVE_TAB`. New rotation reason `'unverifiable'`. New events/warnings (`error` event codes): `HIGHWATER_UNAVAILABLE`, `HIGHWATER_WRITE_FAILED`, `BAD_CHAT_STATE`, `SYNC_STALLED`, `PENDING_BACKLOG`, `JOIN_PROOF_INVALID`, `VOUCH_MISMATCH`.
* **High-water fail-closed:** a sender chain that already issued counters but has no readable mark (no storage in a Worker, throwing `get`, mark never persisted, store restored) is rotated before the first seal of the run (`rotation` reason `unverifiable`, or `rollback` if the mark is ahead). A throwing `set` never blocks sending: one warning, rotation after the next restart.
* `engine.acceptMember(chatId, userId)`, `MemberView.newMemberPending`, event `newMemberPending`, `ChatSummary.syncStalled`; `onboard({appLock})`, `setAppLock`, `appLockStatus` (round 1).
* **Chat-level trust (CHANGED semantics of `newMemberPending`/`acceptMember`):** each chat keeps a trusted member set (`ChatRecord.trustedUsers`, always set; legacy records are migrated on load to `[self]` + verified contacts, never trust-all): the creator, the verified inviter, joiners whose join proof we verified, members vouched by a verified signer, or accepted by `acceptMember`. Any other member the server announces (new users, KNOWN contacts added to another group, a third member of a direct chat) is `newMemberPending`: no sender key is sent to them and their messages stay `pending-decrypt`. The kind of an existing chat can never change (`BAD_CHAT_STATE`).
* **CHANGED `MessageView.key`:** `chatId:seq` (stored) or `pending:<clientMsgId>` (outbox). `loadLatest` no longer drops a message that moves outbox -> store while the page is being read.
* A stalled catch-up (`SYNC_STALLED`) keeps new messages queued unsealed (visible as `pending`); it clears on the next reconnect.
* Store: `LocalStore.existingSeqs(chatId, seqs)` (new method, implemented by both stores); `OutboxRecord.unsealed`, `ChatRecord.trustedUsers` (new optional fields); all content fields are sealed by `SealedStore` (ADR-001).

## 15. Public facade for features (S9)
Features never reach into the engine. `engine.internals` (the raw context) is a diagnostics handle for engine tests only; an eslint rule (`no-restricted-syntax`, `web-ui/eslint.config.js`) and a test (`src/engine/internals-usage.test.ts`) fail the build when it is used outside `src/engine/`, `*.test.*` files and the legacy allowlist below. Everything a feature needs is a method on `Engine` (all additive):

| Method | Purpose |
|---|---|
| `sealForFeature(feature, label, plain)` / `openForFeature(feature, label, blob)` | Seal a small feature secret (e.g. the search index master key) under the account key (LDK-derived record key, AES-GCM, AAD = feature + label). `feature` is `[a-z][a-z0-9-]{1,23}` and may not be an engine table name; opening a blob under another feature/label fails with `AUTH_FAILED`. Search uses `('search','master')`, which is byte-compatible with the previous direct call. |
| `enqueueBody(chatId, body)` | Queue any already-validated message body through the outbox (sealed once, persisted with the advanced chain state before anything is sent). `engine/media.ts::sendMedia` validates photo/file/voice bodies and calls it. Throws `PASSIVE_TAB` when this tab does not hold the account lock. |
| `sendCallMessage(chatId, {callId, callKey, video})` | The sealed call-invite message of a 1:1 call (also the history entry). |
| `signWithIdentity(bytes)` | ECDSA-P256 signature with this device's identity key (call signalling). The private key never leaves the engine. |
| `peerIdentityPub(userId)` | `{identityPub, deviceId}` of a known contact, or `null` when unknown or when a changed key waits for `acceptKeyChange` (no signed signalling to or from such a peer). Own device id: `engine.me.deviceId`. |
| `turnCredentials()` | `GET /api/turn` through the engine's authenticated client (re-login on 401 included). |
| `accountGone` (getter) + event | `'missing'` \| `'disabled'` \| `null`. Set when the server no longer accepts this device: `403 disabled` at once (the answer comes only after a valid signature), or `401 invalid_credentials` on **3 consecutive silent logins, each with a fresh challenge**. A single 401 can be benign (the server restarted and lost the in-memory nonce, a replayed or expired nonce), so one or two never count. Network errors, 5xx, 429, `origin_denied`, a proxy's own 401 (no `invalid_credentials` body), a login in a locked app (none is tried) and any success reset the streak (`missing` clears itself on the next successful login). All silent logins go through one single-flight path (`ensureSession` and the REST re-auth). The UI (`App.tsx`, `features/onboarding/AccountGone.tsx`) shows one sentence and one button that runs the erase. |
| `deleteAccount()` -> `'deleted'` \| `'no-session'` \| `'last-admin'` \| `'offline'` | `DELETE /api/me` with the session cookie only, so it works WHILE LOCKED (no keys). Never throws. 401: when unlocked one silent login is tried and the call repeated, when locked none (no keys) -> `'no-session'`. `400 last_admin` -> `'last-admin'` (nothing changes). Network error or any other server answer -> `'offline'`. On `'deleted'` the engine stops (the server closed the socket; no "disabled" is announced). It does not erase the device: `src/app/erase.ts::deleteAccountAndErase()` does that afterwards (also for `'no-session'`/`'offline'`, with a one-time note on the first-run screen that the server account could not be removed). |
| `onWipe(hook)` -> unsubscribe | Runs inside `logoutAndWipe()` after `stop()` and BEFORE the server session is closed and the local store is cleared; hooks run in registration order, a throwing hook never blocks the logout. Used by search (index deletion) and notifications (push unsubscribe). |

### Profile photo
| Method | Semantics |
|---|---|
| `getProfile()` -> `{name, avatar?}` | Own profile; `avatar` is raw base64 of a 128x128 JPEG (no `data:` prefix), absent = none. |
| `setProfile({name, avatar?})` | `avatar` undefined = keep the current photo (a rename never drops it), `''` = remove, else a base64 JPEG that passes `isValidAvatar` (else `BAD_ARGUMENT`). Stores the profile (sealed settings key `profile`) and sends it into every active chat. Calls made while a send is running are coalesced into one more send of the latest stored profile. Emits `profile` when the photo changed. |
| `contactAvatar(userId)` -> `string \| undefined` | Synchronous, in memory: a contact's validated photo (what the UI renders; re-read on the `profile` event; the chat summaries' change detection in `app/state.ts` does not look at photos). |
| `MemberView.avatar`, `ChatSummary.avatar` | Same string for other members; `ChatSummary.avatar` is the peer's photo of a DIRECT chat (groups: always undefined, initials). |
| `isValidAvatar(s)`, `AVATAR_MAX_B64` (24,000) | The strict validator (see PROTOCOL.md 5c). |

The picture is processed in `features/profile/avatarImage.ts` (lazy chunk with the editor): decode with `createImageBitmap(..., {imageOrientation:'from-image'})`, crop, 128x128 canvas, JPEG with quality lowered until the base64 fits, metadata segments stripped (APP1..APP15 and comments dropped).

### Presence and active invite links
| Method | Semantics |
|---|---|
| `presenceOf(userId)` -> `{online, lastSeenAt (ms, minute precision) \| null}` \| `undefined` | In-memory, never stored. `undefined` = show nothing: peer hides it, never connected, we hide ours, or this client is not connected right now (nothing stale-looking is shown while offline or passive). Event `presence`. |
| `getPresence()` | `GET /api/presence`, replaces the map (also done on every connect, and shortly after the set of direct-chat peers changes). Empty when we hide ours. |
| `getShowPresence()` / `setShowPresence(bool)` | Own setting (`GET /api/me` / `PUT /api/me/presence`). Off: map cleared, frames ignored; on: reloaded. |
| `createInvite(chatId, expiresInSec = 30 d)` | Unchanged API; now also keeps the link, sealed, in the `secrets` table under `link:<idHex>` (same session sealing as `invite:<idHex>`). |
| `createRegistrationInvite({expiresInSec = 30 d, maxUses = 1})` | Admin only (`POST /api/admin/invites`); the Admin screen uses it; the link is kept like chat invites. |
| `listInvites()` -> `InviteLinkView[]` | `GET /api/invites` joined with the stored codes (`code` is `null` when this device has no stored link). Stored links of invites the server no longer lists (expired, used up, revoked) are removed here (not when the list is full at 200). |
| `revokeInvite(idOrCode)` | `DELETE /api/invites/{id}` (404 = already gone = success) and removes the `link:` and `invite:` records. Accepts the 22-char invite id or the 64-char code. `leaveChat` and the `removed` event forget the stored links of that chat. Sign-out / erase clears the whole store. |

### Replies and forwards
| Method | Semantics |
|---|---|
| `sendText(chatId, text, opts?: {reply?: ReplyRef; fwd?: FwdInfo})` | `opts` is optional and additive. `reply = {id, from, seq?}` quotes a message of THIS chat (id = its `clientMsgId`, from = its sender's userId); `fwd = {name}` marks the text as forwarded (the name is trimmed, stripped of control/bidi characters and cut to 64). Both are validated with the receiver's own rules; anything invalid throws `EngineError('BAD_ARGUMENT')` and nothing is queued. Wire format and rules: PROTOCOL.md 5b. |
| `findMessage(chatId, clientMsgId)` -> `MessageView \| null` | One stored or still-queued message of that chat, for resolving a quote at render time. A message deleted for everyone is returned as a tombstone (`deleted: true`, body null, sender kept); `null` for unknown ids, messages deleted only for me and control messages. It never looks in other chats. The UI shows the quote only when `msg.senderUserId === reply.from`. Unknown chat -> `NOT_FOUND`. |
| `enqueueBody` (media) | `engine/media.ts::sendMedia` also validates `reply`/`fwd` on photo/file/voice bodies with the decoder and rejects (`BAD_ARGUMENT`) a body whose extras would be dropped by a receiver. |

`MessageView.body` of text/photo/file/voice carries the validated `reply` / `fwd` when present. The chat-list preview and the search index use the message's own text only (never the quote or the forward name). The UI side lives in `features/messages/{reply,Quote,ReplyBar,forward,forwardMedia}`: pending reply per chat in memory (a signal above the Composer), swipe-right and menu "Reply", jump-to-original in `MessageList` (loads the older gap in pages of 500, at most 12 pages, then scrolls and flashes), forward picker (full-screen overlay, archived chats last, closed chats not offered, chats waiting for a key-change decision disabled) and `forwardMedia` (download+decrypt once, re-encrypt per target with a new key through `media/send.ts::Sender`, attachments over 64 MiB are not forwardable).

### Deleting messages
| Method | Semantics |
|---|---|
| `deleteMessagesForMe(chatId, ids)` -> `DeleteResult[]` | Local only, nothing is sent; any stored text/photo/file/voice message, own or received (also in a closed chat). The row becomes a hidden tombstone (`deleted: 'me'`, body/envelope erased): it is not returned by `loadLatest/loadBefore`, is not resurrected by a re-ingest of the same seq, no longer counts for unread and no longer feeds the chat preview. |
| `deleteMessagesForEveryone(chatId, ids)` -> `DeleteResult[]` | Own, already sequenced messages only. Queues one `delete` body per 50 ids through the normal outbox (offline-safe, resent byte-for-byte), then writes the tombstones (`deleted: 'all'`, `MessageView.deleted = true`, body null, kind `unknown`). Per-id outcome `deleted` / `not-found` (unknown or already deleted) / `not-deletable` (calls, system rows, undecryptable) / `not-own` / `not-sent` (still in the outbox: no seq yet). Throws `EngineError` only for chat-level problems (`NOT_FOUND`, `BAD_ARGUMENT`, `CHAT_CLOSED`, `KEY_CHANGE_BLOCKED`, `PASSIVE_TAB`) and then nothing changed. |
| `pendingIndexRemovals()` / `ackIndexRemovals(chatId, seqs)` | Durable list of search-index entries to erase (a delete can arrive while the index is closed); the search service drains it on start and acknowledges after a flush. |

Chat preview and unread after a delete: the preview falls back to the newest remaining previewable message (looking back at most 300 rows; none -> no preview), `unread` drops by the deleted unread messages. `delete` control messages are never listed, never count for unread/preview and carry no indexable text. Late-arriving targets of a received delete never reach `stored` or the search index with content. The bubble of a tombstone has no actions; features (search, media cache) react to the `deleted` event.

### Archive and delete chat
| Method | Semantics |
|---|---|
| `archiveChat(chatId)` / `unarchiveChat(chatId)` | Local, per device, never synced. `ChatSummary.archived` (reactive through the `chats` event). Only ACTIVE chats can be archived (a closed chat is a no-op: the UI lists closed chats under Archive by `state`; `archived` is false for them). A new incoming, previewable message (not our own, not profile/system rows) un-archives the chat automatically. Unknown chat -> `NOT_FOUND`. Stored as `settings.archivedChats` (sealed at rest like every `settings` value). |
| `deleteChat(chatId)` -> `'deleted' \| 'not-found' \| 'offline' \| 'failed'` | Erases the chat from THIS device. Closed chat: erased directly. ACTIVE chat: `leaveChat` first (server revokes our invites); only if that worked the erase runs; offline -> `'offline'`, any other failure -> `'failed'`, and then nothing is erased (a 404 from the server counts as "not a member any more" and continues). Nothing is deleted for other members. Throws `PASSIVE_TAB` like the other mutators. Emits `chatDeleted {chatId, mediaIds}` and `chats`. |
| `pendingChatPurges()` / `ackChatPurge(chatId)` | Durable list (`settings.purgeIndex`: `{chatId, upTo}`) of deleted chats whose search-index documents still have to go; the search service drains it on start / on `chatDeleted` (`IndexCore.removeChat(chatId, upTo)`, one state write) and acknowledges after a flush. `upTo` = highest seq the chat had, so documents of a later re-join of the same chat id stay. |

**Erase list** (`engine/archive.ts`, `ChatArchive.erase`): (1) the tombstone `settings.deletedChats` `[{chatId, at}]` is written FIRST together with the purge entry, so a crash is finished by `load()` (the chat record is deleted last); (2) store rows: `messages` (all seqs, tombstones included, paged by 500), `pending`, `members`, `outbox`, `drafts`, `meta idxrm:<chat>` (index-removal log), `meta delintents:<chat>`, `secrets sender:<chat>` (our sender chain) and `recv:<chat>:*` (receiver chains), `secrets invite:*` of that chat (join-proof secrets) and `link:*` (stored invite links, `InviteLinks.forgetChat`), the early vouches of the chat (`settings.earlyVouches`), finally `chats`; (3) memory: `ctx.chats/members/drafts/outbox`, `KeyService.senders` (chain destroyed) and held dms, `MessageService` timers/cursors (`forgetChat`); (4) events: `chatDeleted` -> `features/media/purge.ts` drops the decrypted media (object URLs) of its messages, the search service removes the index documents. NOT deleted: `contacts` and their trust (global per person; a contact trusted through another chat stays trusted), other chats' keys, profile, the high-water marks (a bare number per `(chat, skId)` in the separate `hw` store: they only prevent counter reuse).

**No resurrection.** `deletedChats` is bounded (500) and pruned after 30 days (the server retention window: no frame can name the chat after that). While a marker exists: `applyChatState` (`chat_state` frames) returns without creating anything; `msgs` / `msg` / `member` / `removed` / `sent` / `receipt` frames already ignore unknown chats; `dm` frames for it are dropped AND acked (`KeyService.handleDm` returns `'drop'`, so the server frees them); the `hello` cursors list only chats we hold, so no sync is requested or acknowledged. The server sends `chat_state` only for chats we are an active member of, so the only way a marker is ever consulted is a race with a rejoin. An explicit `joinWithInvite` (fresh invite; a group invite carries the same chat id) lifts the marker for that chat (`allowRejoin`), a new direct invite creates a new chat id anyway.

Jump-to-message needs no engine support: search results open the chat window around a seq with the existing `loadBefore(chatId, seq + 1, n)`.

### Connection diagnostic and "Try again"
| Member | Semantics |
|---|---|
| `connectionDiagnostic` (getter) + `failures` / `lastFailure` on the `connection` event | Read-only. `failures`: connection attempts that failed in a row since the last `welcome` (0 once connected); `lastFailure`: `'api'` (the REST pre-flight: session check / silent login), `'socket'` (the WebSocket never opened or closed before it did) or `'welcome'` (it opened but the server's `welcome` never came) or `null`. A drop of an established connection is not a failed attempt. |
| `retryConnection()` | "Try again": abandons a stuck or backing-off attempt and connects now (no back-off wait). A live connection is left alone. `reconnect()` still means "drop the socket and go through the back-off". |

Why: there used to be no timer on the handshake, so a path where the socket never answered left the UI at "Connecting" for ever. `WsClient` (`api/ws.ts`) now has a **connect watchdog** over the whole attempt (pre-flight + handshake + `welcome`): 10 s, growing by 5 s per failure in a row (capped at 30 s) so a slow-but-working link is not starved. On expiry the socket is closed, the attempt is abandoned (generation bump: a late REST answer or frame of the old attempt is ignored), the failed phase is recorded and the normal back-off (0.5 s doubling to 30 s) schedules the next attempt. A `welcome` resets the counters and the back-off. UI: from 2 failures in a row the chat list shows "Can't reach the server. Check the network." with a "Try again" button (`features/chats/ConnBar.tsx`), the chat header says "Can't reach the server" instead of "Connecting". There is deliberately no long-poll fallback transport (see `docs/research/2026-11-29-connect-failure.md`). Tests: `api/ws.test.ts` ("connect watchdog", fake timers), `features/chats/connbar.test.tsx`.

The calls feature uses this facade too; the legacy allowlist is gone (eslint rule and `internals-usage.test.ts` have no exceptions).
