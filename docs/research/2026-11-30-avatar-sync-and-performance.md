# Profile photo sync and performance at 1000 chats (2026-11-30)

Method: read-only analysis by an Opus architect agent (no measurements were taken; time estimates are [inferred]). Input to the implementation of lazy profile sync and the speed work.

## A. Why "the photo reached only me"
Nothing in the code proves which cause it was. Ranked, with the check that confirms each:

| # | Cause | Check |
|---|---|---|
| 1 | The receiver had not synced yet (an Android PWA in the background has no socket; delivery is store-and-forward and the profile is applied at the next hello/catch-up). Fits "phone to Mac works, Mac to phone does not". [inferred, most likely] | server SQL: a message from the Mac's device after time T exists and the phone's delivered cursor is below its seq |
| 2 | The send failed silently on the Mac: `enqueueInternal` swallows every failure and only emits an engine `error` event nobody listens to (`engine/messages.ts:301-307`); `KEY_CHANGE_BLOCKED`, `CHAT_CLOSED`, `STORE`; a profile outbox item that failed for good is never shown or retried (`messages.ts:452-463`). | server count of the Mac's messages after T; a failed `profile` row in the Mac's outbox |
| 3 | The receiver stored it as pending-decrypt (sender key rotated, `distribute` does nothing while offline/passive) | the phone's `pending` table |
| 4 | **Real bug:** joining a chat overwrites an existing contact record and drops name and photo (`engine/chats.ts:257-259`); they come back only when the inviter re-sends the profile (`:667`) | did the phone join a new chat from the Mac after the change |
| 5 | Profiles applied "last processed wins" not newest-by-time (`chats.ts:753-764`) | low |

Ruled out: UI re-render (rows read `peerAvatarSrc`, which subscribes to `profileVersion`).

Scale problem of the current fan-out: N chats x about 24 KB. After roughly 650 chats the per-device byte budget (16 MiB burst) answers `rate_limited` and the rest drains at 32 MB/h, while the user's own messages queue behind the 64-frame window.

## B. Design chosen: owner pushes, nothing changes on the wire
- Setting `profile` gains `rev` and `avatarRev` (missing = 1). `ChatRecord.profSent {rev, avatarRev}` (missing = {1,1}, so an upgrade does not resend to 1000 chats). `ContactRecord` gains `profileTs` and `avatarKey` (short hash).
- Name-only change and photo removal: light send (no `avatar` field, or `avatar:''`) to all chats. New photo: heavy send at once to the 10 most recently active non-archived chats plus the open chat; the others get a light send now and the photo lazily.
- Lazy heavy triggers (only when the chat is behind): the owner sends a message in the chat (profile queued first), opens it, receives a batch in it, or a presence "online" frame of the direct peer arrives. Plus a paced background trickle (one outstanding heavy item, 10 s after the previous `sent`, pause 5 min on `rate_limited`, skip chats whose members already hold the photo through another chat).
- The marker is written atomically with the outbox row (`chatPatch` in `enqueue`). A failed profile item resets the marker.
- Receiver applies a profile only if its server ts >= `profileTs`; join keeps an existing contact when `identityPub` and `deviceId` are equal.
- Rejected: receiver-side pull (old clients render an unknown message, costs a stored message per open, useless while the owner is offline), eager send to all, photo as a server media blob.
- Tests T1-T10 (top-10 split, name-only, lazy trigger order, crash atomicity, trickle pacing, covered skip, blocked chat, older-ts, join keeps contact, integration). Review mandatory.

## C. Performance audit (ranked by gain x certainty)
1. Every reconnect reprocesses all chats: a `chat_state` per chat on every hello (`backend/internal/ws/ws.go:339-348`), handled serially behind `frameMu`; each writes the chat and all members, hashes a fingerprint per member (`chats.ts:549`), runs distribute/retryPending/drainHeld/emitChats. Fix: no-op fast path (equal chat and members: skip; same device and key: skip the fingerprint). Review mandatory (security adjacent).
2. A full list rebuild per UI frame: `engine.listChats()` builds 1000 summaries (`state.ts:135`, `chats.ts:93-138`, `outboxStateFor` scans the outbox), plus `chatSig` for all rows and `presence.onChats` O(chats x members). Fix: per-chat summary cache invalidated by `emitChats` ids; debounce presence.
3. Boot reads members chat by chat (`chats.ts:57-59`): 1000 sequential IndexedDB reads. Fix: `listAllMembers()` (one `getAll`).
4. Chat list not virtualized (`ChatList.tsx:58-62`); FLIP reads `offsetTop` of every row. Fix: `content-visibility:auto` + intrinsic size, FLIP only for visible rows.
5. Avatars: every row subscribes to the global `profileVersion`; URL cache 256 < rows; `avatarSig` samples can collide. Fix: `avatarKey` in views, key the cache by it, raise to 1024.
6. `refreshPreview` decrypts 20 messages on every message, even for profile items (`messages.ts:249,422,707`). Fix: keep `lastPreview` when new items are not previewable.
7. Full outbox scans (`hasUnsealed`, `flushLoop` sort): O(n^2) in bursts. Fix: per-chat index.
8. Hello with 1000 cursors is about 50 KB (frame limit 256 KiB, ceiling about 5000 chats); needs a protocol change, deferred.
Already fine: message list virtualized, search indexing in a worker, unread counts incremental.
To measure in a real browser (seeded 1000 chats and 50k messages): time hello to last `chat_state`, `flush()` duration, cold start to first list paint, scroll fps, rows re-rendered per `profile` event, catch-up messages per second.

## Status (implementation)
| Item | Status | Measured effect (node, MemoryStore; see TESTING.md) |
|---|---|---|
| C1 `chat_state` no-op fast path | done | hello of 1000 equal states: 1000 writes / 1000 hashes / 1000 events -> 0 / 0 / 0 |
| C2 summary cache, presence, `mergeChats` | done (validated cache, not event-invalidated) | unchanged chats return the same object; 1 rebuild per changed chat; presence looks at the named chats only |
| C3 `listAllMembers` | done | IndexedDB boot read of 1000 chats about 7x faster |
| C4 list rendering | done: `content-visibility` was already in place, FLIP limited to the first 40 rows | FLIP layout reads capped at 80 per reorder (test); browser frame times NOT measured |
| C5 avatars | done: `avatarKey` in views, rows no longer subscribe to `profileVersion`, URL cache by key (1024 / 8M chars) | a profile event re-renders 0 rows (test) |
| C6 `refreshPreview` | done | 0 tail reads for non-previewable or newer items; 500-message catch-up: 0 reads |
| C7 outbox index | already done before this work | - |
| C8 hello size | not done (protocol change) | - |
