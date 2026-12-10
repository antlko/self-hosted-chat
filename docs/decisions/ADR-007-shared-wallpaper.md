# ADR-007: Shared chat background (both people see the same wallpaper)

Status: accepted for implementation 2026-12-09 (adviser memo, Opus; user confirmed: neutral wording, a peer's shared change replaces my local override). Builds on the per-chat local wallpaper (docs/UX.md "Chat background").

## Decision
One new sealed body kind `wallpaper`, carrying only a preset id and effects (no photo on the wire). Sent through the normal outbox (`engine.enqueueBody`). Stored as an ordinary row with weight 0 (listed in history, drawn as a centred service line, not previewable, not deletable, not reactable, no unread/preview/bump/notification). The shared value lives in the wallpaper FEATURE (its own sealed IndexedDB), not in the engine. Engine change = decoder + 3 tiny initial-bundle hooks only. Direct chats only (groups out of scope). Custom photos stay "for me only" (a later ADR may add `kind:"photo"` + media).

## Update 2026-12-10 (owner request)
A background change must look like a new message in the chat list. The kind is now in `PREVIEWABLE`: one unread, `lastMessage` of kind `wallpaper` (the row shows "Chat background changed" or, for my own change, "You changed the chat background"), activity bump, an archived chat returns, local notifications follow the unread count. Still not deletable, not reactable, not searched. Known edge: the kind is meant for direct chats; a group member who sends one anyway would add an unread and a list line for a row the group UI does not draw (opening the chat clears it).

## Wire (PROTOCOL.md new section 5e; no server/schema/crypto change)
`{"v":1,"t":"wallpaper","kind":"preset"|"none","id":"<preset id or ''>","blur":0..100,"dim":0..100,"pattern":bool,"at":<int ms>}`
- No `from`: the author is the envelope-authenticated senderUserId. Chat-wide, no target message.
- Decode (engine/body.ts) reads only these 7 keys with strict types: kind in {preset,none}; id string <= 16 chars; integer blur/dim 0..100; boolean pattern; integer `at` 0..MAX_SAFE_INTEGER. Any structural failure => `{t:'unknown'}` (as reactions). Unknown but well-formed preset id is kept; the feature maps it to `none`. kind `photo` is rejected (unknown) in v1.
- Feature runs every received value through `model.sanitize()`; CSS is built only from PRESETS table entries and clamped numbers. No wire string ever reaches CSS or a URL.
- Either person may change it. Rows in group chats are ignored (service line renders nothing; UI never offers it in groups).
- Not in PREVIEWABLE (weight 0) and not in DELETABLE (`canAct` false: no menu/select/forward/copy/delete/reactions). Search excludes it (text only). Push wake-ups stay generic (same accepted limit as reactions, SECURITY.md).
- Old clients: decodeBody falls back to `unknown`, Bubble.tsx shows "Unsupported message" (permanent on a stale tab for rows it processed; the background change is missed there until the next change). Accepted: the server ships the SPA so both peers update on next load. No capability gate (would be a wire change). Do NOT hide unknown rows (ADR-005 rule). Ship in one release.

## Ordering (pure function in features/wallpaper/model.ts)
Slot `{wp, seq, lastAt:{userId:maxAt}, upTo}`. Apply a row iff `seq > slot.seq` AND `at > (lastAt[sender] ?? -1)`; then `slot=row`, `lastAt[sender]=at`. Lower-seq rows are ignored (both sides see the same seq order => convergence). The `at` guard only drops a sender's own older change re-sent late by an outbox retry; a lying clock can only block the liar's own later changes. Sender sets `at = max(Date.now(), lastSentAt+1)`. Not `(at,seq)` across senders (a peer with a huge `at` could pin the wallpaper).

## Local state (wallpaper IDB, no version bump)
Row `{s?, p?, h?}`: existing `s`/`p` become the LOCAL OVERRIDE ("for me"; migration: existing wallpapers become local, never broadcast; `s` optional, `read()` must handle that). New `h` = sealed shared slot (label `h:<chatId>`): `{wp, seq, upTo, lastAt, sentAt, pending?:{wp,at,cmid}}`. Effective = local override, else pending (my queued Apply), else shared, else none; `load()` also returns `source`.
- Accepting a newer shared row (from either person, incl. my own Apply for both) CLEARS the local override and deletes its photo (both sides must match).
- `save(kind none)` clears only the override. `forget(chatId)` (chat deleted) drops the whole row.
- Feeds: the engine `stored` event (decrypted, ascending, own+incoming) -> lazy `applyBatch`; a catch-up scan when the Layer mounts for a direct chat (walk loadLatest then loadBefore back to `upTo`, cap 2000 rows, fold ascending, set `upTo`). Older-page loads and search jumps add nothing (lower seqs ignored).
- New device / restore / move: messages do not move (move/package.ts), so the background starts at default until the next change: document it.
- Pending cleared when my own row is stored or its outbox item is discarded; a failed item shows on the service line "Not sent, tap to retry" (`engine.retrySend`).
- Lock/erase: `clearMemory`/`dropAll` as today; the `gen` guard must also cover the decrypted `h` slot.

## UI
Picker becomes a draft with live preview and ONE primary "Apply" button + a "For both" switch (default on, direct chats only). Choosing "My photo" forces it off with the hint "Photos are only shown to you." "Default" + "For both" sends `kind:"none"`. "Reset (for me)" removes my local override. Apply sends nothing when the shared value is unchanged. Passive tab: error toast, nothing changes. Client sends only on Apply, never on slider moves. Service line (centered like a date separator, `<bdi>` name): en "{name} changed the chat background" / "You changed the chat background"; ru "{name} изменил(а) фон чата" / "Вы изменили фон чата"; uk "{name} змінив(ла) фон чату" / "Ви змінили фон чату" (neutral: gender unknown).

## Bundle
Initial chunk gets only: decode case (~120-170 B gz), grouping `prev=null` (~25 B), MessageList branch (~70 B), index.ts `stored` filter (~50 B) = ~270-320 B. Everything else lazy (reducer, store, sync, Note, Picker). Write the decode as one boolean expression; merge the `stored` filter into the existing subscribe callback. The budget (110 KB) is not the developer's call to raise.

## Contracts
C1 (first): engine/body.ts (WallpaperBody type + decode; NOT in PREVIEWABLE/DELETABLE), engine/index.ts export, engine/body.test.ts, engine/integration/s28-wallpaper.itest.ts, docs PROTOCOL 5e + CLIENT-ENGINE section 15 note. Acceptance: valid decode exact, extra keys dropped, malformed => unknown; unread/preview/archive unchanged on receipt; loadLatest lists it and `stored` carries it; deleteMessagesForEveryone => not-deletable, setReaction => not-reactable; prove local notifications do not fire (weight 0).
C2 (after C1): features/wallpaper/{model.ts (toBody, fold reducer), store.ts (h slot, optional s, effective/source, override clear), sync.ts (lazy: applyBatch, catchUp, share(chatId,wp)), instance.ts, index.ts (one `stored` filter)} + tests. API for C3: share(chatId,wp), setLocal(chatId,wp,photo?), clearLocal(chatId), load(chatId)->{wp,url?,source}. Tests: reducer seq order/stale retry/liar `at`/idempotent/out-of-order; old rows migrate as local; shared row clears override+photo; group rows ignored; lock race; chatDeleted forgets.
C3 (after C1, parallel to C2 on disjoint files): Picker.tsx, Note.tsx, strings.ts, wallpaper.css, messages/grouping.ts (after a wallpaper row set prev=null), MessageList.tsx (one lazy branch), docs/UX.md, Playwright spec (A applies; both see the line and the same data-wp; photo never sent; line not selectable/no menu).
Reviewer must attack: decode strictness + CSS injection; convergence under concurrent/retried sends; override-clearing cannot be triggered from a group or non-member; weight 0; old-client behaviour; IDB migration (rows without `s`); bundle delta.
