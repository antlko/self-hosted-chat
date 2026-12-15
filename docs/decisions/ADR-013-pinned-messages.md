# ADR-013: Shared pinned messages (2026-12-14)

Status: accepted. Pattern: ADR-007 (shared wallpaper). Server, schema and crypto unchanged.

## Decision
One new sealed body kind `pin`, sent with `engine.enqueueBody`, stored as an ordinary listed row of weight 0 (no unread, preview,
activity bump, un-archive or notification; not DELETABLE, not REACTABLE). State lives in a lazy feature `features/pins` (own sealed
IndexedDB `pins`, copy of the wallpaper store). Works in direct chats and groups; ANY member may pin / unpin (user-confirmed
recommendation). The engine changes only in the decoder + type/`PINNABLE` export.

## Wire (PROTOCOL.md 5g)
`{"v":1,"t":"pin","id":<target clientMsgId, uuid>,"from":<target author userId>,"seq":<int 1..2^31-1>,"on":<bool>,"at":<int ms>}`
- `from` binds the pin to the real author (as reactions do); a row whose stored target has another author is ignored.
- `seq` = target seq (ordering / jump); the stored seq wins when the target is stored locally.
- Pinner = envelope-authenticated sender (no field). `at = max(now, lastSentAt+1)`.
- Strict decoder: only these keys, any failure -> `unknown`. `PINNABLE` = text, photo, file, voice.

## Folding (`features/pins/model.ts`, pure)
Per chat: entries per target `{on, from, tseq, by, rowSeq, lastAt:{sender: at}}`. A row applies iff `rowSeq > entry.rowSeq` AND
`at > entry.lastAt[sender]` (guard per (sender, TARGET), NOT per chat like wallpaper: a late retry for pin A must not be dropped after
a pin of B). Unpins stay as tombstones. UI limit 20 pins per chat (toast "Unpin a message first", never auto-unpin); receiver hard
limit 200 entries (tombstones evicted first, then lowest tseq).

## UI
Bar above the list: pins whose target resolves (stored, not deleted, author == `from`), newest first by seq; tap jumps with the
existing `jumpToMessage` + `.flash` fade, then the bar moves to the next older pin; segment indicators. Pin shows a centred tappable
service line ("X pinned a message"); unpin draws nothing. Menu item Pin / Unpin on pinnable, sequenced, non-deleted messages.
Targets deleted or missing on this device are hidden but kept in the slot.

## Feeds / limits
Live: `stored` filter (`kind==='pin'`) lazily loads `applyBatch`. Catch-up scan on chat open back to `upTo`, max 2000 rows (safety
net). A new device / group newcomer has no targets and so no pins (as wallpaper). Old clients show "Unsupported message" (accepted).
Unread / chat-list line: a pin does NOT count (weight 0), to avoid noise in busy groups.

## Rejected
Admins-only (no receiver-trustable role); engine-owned state (larger engine change); text snapshot in the body (duplication,
spoofable); hiding pin rows; one row carrying the whole list (concurrent edits lose pins).

## Tests / review
Model: seq order, stale retry, late retry of another target still applies, `from` mismatch ignored, tombstones, idempotent under
arrival order, 200 cap, pending reconcile. Engine: weight 0, listed, `stored`, not-deletable, not-reactable. Playwright: direct +
group, jump to a target outside the loaded window. Independent review mandatory (wire change).

## API (`features/pins`, for the UI: PinBar, service line, message menu)
Code: `web-ui/src/features/pins/{model,store,sync,instance,index}.ts`. Only `sync.ts` is imported by UI code (lazy, `import('../pins/sync')`);
`index.ts` (registered in `features/index.ts`) is the tiny initial-bundle part: `stored` filter (`kind==='pin'`), `chatDeleted` -> `forget`, wipe -> `dropAll`.
State: sealed IndexedDB `pins` (label `h:<chatId>`, listed in `KNOWN_DBS` of `app/erase.ts`); lock clears memory and drops in-flight reads / writes.
- `load(chatId): Promise<PinList>` with `PinList = { items, ids, failed }`. `items`: resolved pins only (target stored, not deleted, pinnable, author == `from`),
  newest target seq first; `PinItem = { id, seq (stored seq), by (userId), view (MessageView of the target), pending }`. `ids`: every effectively pinned target id,
  resolved or not (menu: `ids.has(msg.clientMsgId)` -> "Unpin", else "Pin"). `failed`: one of my pins was refused ("Not sent, tap to retry").
- `subscribe(chatId, cb): () => void`: `cb` at once and on every change (stored pin rows, my pin queued / acked / refused, a pinned target arrives or is deleted).
  Call `catchUp(chatId)` once when a chat opens (safety net, <= 2000 rows back to the last scan).
- `pin(chatId, target: {clientMsgId, seq, senderUserId, kind, deleted?}, on): Promise<{ok:true}|{ok:false,error}>`. Errors: `LIMIT` (toast "Unpin a message
  first"), `NOT_SENT`, `NOT_PINNABLE`, `NO_CHAT`, `BAD_TARGET`, or an EngineError code (`PASSIVE_TAB`, `CHAT_CLOSED`, `KEY_CHANGE_BLOCKED`...). `ok:true` also when nothing
  had to be sent. `MAX_PINS` = 20 is exported. `retry(chatId)` re-queues refused pins.
- Service line of a stored `pin` row (render only when `body.on`): `senderLabel(chatId, row.senderUserId)` (`null` = me, `''` = unknown member) and
  `await target(chatId, row.body)` -> `{seq}` (tappable: `jumpToMessage(seq)`) or `null` (target gone / not here: plain, not tappable). An unpin row draws nothing.
- Bar tap: jump to `items[i].seq` (stored seq); after a jump show the next older item (`i+1`, wrap to 0).
- Ordering, caps and the stored-target `from` check are in `model.ts` / `sync.ts` (a row contradicting a STORED target is ignored before folding).

## Update 2026-12-14: how a pin shows in the chat (UI only, no wire change)
- A pinned bubble shows a small pin icon left of its time (one signal `features/pins/marks.ts`, fed by the single per-chat subscription of the pin bar; no per-bubble subscription).
- The service line quotes the target: `You pinned "text"` / `{name} pinned "text"`; text is cut at 32 graphemes with an ellipsis, photo / file / voice read `pinned a photo` / `pinned a file` / `pinned a voice message` (never the file name or caption), a missing or deleted target reads `pinned a message`. `sync.target()` now returns `{seq, view}`.

## Amendment 2026-12-14: the bar shows the LAST pinned message
Order of `items` (and so of the bar and the "#N" cycle) is now by pin recency, not by target seq: my queued pins first (by `at`), then the seq of the applied pin row (the server's order, immune to clock skew), then `at`, then target seq (`model.byPinRecency`). Re-pinning an old message puts it first. Tap behaviour is unchanged: jump to the shown pin, then show the next older pin (wrapping). No wire or storage change (`rowSeq` and `lastAt` were already kept). The earlier "newest first by seq" lines above are superseded.
