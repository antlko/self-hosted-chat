# Wire protocol v1 (crypto core)

Authoritative design: `docs/ARCHITECTURE.md` section 2. This file pins every byte layout, label and
encoding so independent implementations agree. Implementations: TypeScript `web-ui/src/crypto/**`,
independent Go reference `backend/internal/e2eref/**` (stdlib only). Test vectors:
`docs/PROTOCOL-vectors.json` (section 12).

## 1. Conventions
- `||` concatenation. `u32` = unsigned 32-bit big-endian. `u64` = 64-bit big-endian.
- Labels are ASCII, no terminator, no length prefix (all labels are fixed, so concatenations are unambiguous
  because every variable-length field is either fixed-size or the last field).
- Primitives: ECDSA P-256/SHA-256 signatures encoded as IEEE P1363 `r||s` (64 B, not DER); ECDH P-256 (32 B x-coordinate
  shared secret); HKDF-SHA256 (RFC 5869); HMAC-SHA256; AES-256-GCM with 12 B nonce, 16 B tag appended to ciphertext;
  SHA-256/SHA-512; PBKDF2-HMAC-SHA256.
- Public keys: raw uncompressed SEC1, 65 B (`0x04||X||Y`). Compressed/hybrid forms are rejected.
- IDs: `deviceId`, `chatId`, `clientMsgId` are 16 raw bytes (UUID bytes).
- `v` = protocol version byte = `0x01`. Message type byte: `0x01` msg, `0x02` SKD.
- Every parser requires exact/bounded lengths and rejects anything else with a typed error (TS: `CryptoError.code`).

## 2. Keys and fingerprint
- `IK`: ECDSA P-256 identity key per device. `SPK_i`: ECDH P-256 signed prekey with `keyId` (u32).
- `spk_sig = Sign(IK, "spk-v1" || deviceId(16) || keyId(u32) || SPK_pub(65))`.
- `fp = SHA-256("fp-v1" || IK_pub)` (32 B).

## 3. Sender-key chain
- State: `skId` (u32), counter `n` (u32), chain key `CK_n` (32 B).
- `MK_n = HMAC(CK_n, 0x01)`, `CK_{n+1} = HMAC(CK_n, 0x02)`; `CK_n` is overwritten after use.
- `okm = HKDF(ikm=MK_n, salt=32 zero bytes, info="msg-v1", L=44)`; `aesKey = okm[0:32]`, `nonce = okm[32:44]`.
- Sender refuses to advance past `n = 2^32-1`.
- Receiver (`next` = lowest counter not yet seen):
  - `n < next`: valid only if `MK_n` is in the skipped store (then removed on success); otherwise REPLAY.
  - `n >= next`: requires `n - next <= 2000` (so from `next=0`, `n=2000` is accepted and `n=2001` rejected: TOO_FAR_AHEAD);
    `n = 2^32-1` is always rejected. Intermediate `MK_next..MK_{n-1}` are stored as skipped.
  - State is committed only after signature AND AEAD AND unpadding succeed (a forged/garbled message never advances the chain).
  - Skipped store holds at most 2000 keys (oldest counters evicted first) and entries expire after 30 days (`pruneExpired`).
- Chain state serialisation (caller encrypts at rest with the LDK):
  - Sender: `0x01||0x01||skId||n||CK` (42 B).
  - Receiver: `0x01||0x02||skId||next||CK||count(u32)||count*(n(u32)||tsMs(u64)||MK(32))`; `count <= 2000`, every `n < next`,
    unique `n`; exact length enforced.
- Persistence and rollback: the sender MUST persist the advanced chain state before sending a message; counter reuse with different
  plaintext reuses an AES-GCM key/nonce. If chain state is restored/rolled back, the sender key MUST be rotated (new skId, redistribute).
- Never deduplicate or key anything on signature bytes or an envelope hash: ECDSA signatures are malleable. Key on (senderDev, skId, n).
- SKD install: an SKD for an existing (senderDev, skId) chain is accepted only if `nStart` is strictly greater than that chain's `next`
  (`shouldInstallSkd`); otherwise a re-delivered SKD would reopen consumed counters.
- Chain start (`KeyService.newSender`): when a chain is created, every ACTIVE member device at that moment (not rejected, no unaccepted key change) is owed
  the chain from its first counter (`n_start = 0`), even if we do not trust it yet; the SKD is sent when it becomes trusted (join proof, vouch). Members that join
  later get the current counter (no history). Without this, messages sealed between "member announced" and "member trusted" were undecryptable for that member (`REPLAY`).
  Explicit trust-on-first-use (`acceptMember`) drops the device from the start list: it starts at the current counter. The start key is wiped once every listed device has it, left, or at rotation.
- Rotation policy (enforced by the application, not the crypto layer): member removal/leave (mandatory), 7 days, 1000 messages, IK change.

## 4. Padding
`padded = plaintext || 0x80 || 0x00*k` with total length a multiple of 256 (k minimal). 255 B -> 256; 256 B -> 512; 257 B -> 512;
empty -> 256. Unpadding strips trailing zeros and requires the final non-zero byte to be `0x80`. Max plaintext 4 MiB.

## 5. Message envelope
```
envelope = v(1) || type=0x01 (1) || skId(u32) || n(u32) || ct || sig(64)
AAD      = "msg-v1" || chatId(16) || senderDev(16) || clientMsgId(16) || v || type || skId(u32) || n(u32)
ct       = AES-256-GCM(aesKey, nonce, AAD, padded plaintext)      (len = padded + 16)
sig      = ECDSA-Sign(IK_sender, AAD || ct)
```
Open order: length checks (`10+272+64 <= len <= 10+(4MiB+272)+64`, `(len(ct)-16) % 256 == 0`), version/type, `skId` equals chain
skId (else SENDER_KEY_MISMATCH), verify signature (AUTH_FAILED), derive key (REPLAY / TOO_FAR_AHEAD), AEAD decrypt, unpad
(failure = AUTH_FAILED), commit chain state. No partial plaintext is ever returned.

### 5a. Body kind `delete` ("delete for everyone")
Plaintext body (inside the sealed envelope above, no crypto change): `{"v":1,"t":"delete","ids":[clientMsgId,...]}`; 1..50 distinct lowercase UUID strings, anything else decodes as the lenient `unknown` kind. It is an ordinary sender-key message, so the envelope signature authenticates who sent it. **Receive rule (security-critical):** an id is applied only if the delete's authenticated sender (device AND user) equals the sender of the stored message with that `clientMsgId` IN THE SAME CHAT, and the target is a deletable message (`DELETABLE`: text, photo, file, voice, xfer and, since ADR-015, todo, poll, article, vnote; never an event row). Everything else is ignored silently. A delete that arrives before its target (or while the target is still undecryptable) is kept as an intent `(chatId, clientMsgId, deleter user/device, ts)` and checked against the target's real sender when the target is decrypted; intents are bounded (100 per deleter device, 2000 per chat, 120 days). The honoured effect is a tombstone: the row (chat, seq, clientMsgId, sender, ts) stays, body and envelope are erased, so a replay of the original is deduplicated by seq and cannot restore it. The server never sees any of this; it stays blind and unchanged.

### 5d. Body kind `reaction` (emoji reactions)
Plaintext body (inside the sealed envelope, no crypto change; the server stays blind and UNCHANGED): `{"v":1,"t":"reaction","id":<target clientMsgId, lowercase UUID>,"from":<target author userId>,"e":<emoji>|"","at":<int ms>}`. It is an ordinary sender-key message, so the envelope signature authenticates the reacting user.
* `from` (1..64 of `[A-Za-z0-9_.:-]`, same rule as `reply.from`) names the target's real author and is kept on purpose: the server only enforces `UNIQUE(sender_device_id, client_msg_id)`, so a hostile member can reuse another member's clientMsgId in the same chat. `from` binds the reaction to the real author (same rule as 5a).
* `e`: a string of at most 16 UTF-16 units; `""` removes the reaction. A receiver maps a bare U+2764 to U+2764 U+FE0F and then accepts only an exact allowlist: the picker set (heart, thumbs up, grinning, rofl, crying, fire, eyes; in this order) plus reserved emoji (thumbs down, open mouth, scream, pray, clap, party popper, thinking, 100, heart eyes). A well-formed `e` outside the list decodes as `""` (it clears that user's slot on this client): no free text, bidi controls or long strings can ever be rendered.
* `at`: safe integer >= 0, sender asserted (sender clock, ms). It orders only the sender's OWN slot. Any other malformed field makes the body decode as the lenient `unknown` kind; extra keys are never copied.
* **Slot and order.** State is one slot `(user, target)`; the last writer wins by `(at, seq)` compared lexicographically (NOT by seq alone: the outbox may resend an older reaction after a newer one). The sender computes `at = max(now, own slot at + 1, newest own queued reaction for the target at + 1)`. A removal stays as a slot with `e:""` so a delayed older reaction cannot bring it back. At most 256 slots per message (cleared slots are evicted first, then new users are ignored).
* **Receive rule (security-critical, same family as 5a).** A reaction applies only to a target in the SAME chat that is `ok`, not deleted, of a `REACTABLE` kind (text, photo, file, voice, xfer, todo, poll, article, vnote), not the reaction itself, and whose real author userId equals `from`. Anything else is ignored silently. A reaction whose target is unknown or still undecryptable is kept as an intent (one per target and user, the highest `(at, seq)`; 100 per sender device, 2000 per chat, 120 days) and checked, then dropped, when the target becomes `ok`. Deleting the target (for everyone or for me) erases its reactions; later reactions are ignored.
* **Storage.** The slots live on the target's local row (`MessageRecord.reactions`, sealed at rest with the body). Reaction rows stay as ordinary hidden rows (sequence dedupe, cursor); they count for no unread, preview, activity or archive revival and trigger no local notification. Web Push: the server cannot tell a reaction from a message, so a reaction wakes the recipient's service worker like any message (documented in SECURITY.md).
* **Old clients** decode `reaction` as `unknown` and show an "Unsupported message" bubble until updated.

### 5e. Body kind `wallpaper` (shared chat background)
Plaintext body (inside the sealed envelope, no crypto change; the server stays blind and UNCHANGED): `{"v":1,"t":"wallpaper","kind":"preset"|"none","id":<string>,"blur":<int>,"dim":<int>,"pattern":<bool>,"at":<int ms>}`, or, since 2026-12-10, `kind:"photo"` (below). It is an ordinary sender-key message; the author is the envelope-authenticated sender (there is no `from`). It is chat-wide and has no target message. Design: `docs/decisions/ADR-007-shared-wallpaper.md`.
* **Bounds (receiver, strict).** Only the known keys are read (seven for `preset` / `none`). `kind` is exactly `preset`, `none` or `photo` (anything else is `unknown`); `id` is a string of at most 16 characters (`""` for `none`; a well-formed id the receiver does not know is kept; the feature draws the default background for it until it knows the id); `blur` and `dim` are integers 0..100; `pattern` is a boolean; `at` is an integer 0..2^53-1 (sender clock, ms). Any structural failure decodes as the lenient `unknown` kind; extra keys (also `__proto__`) are never copied. No wire string may reach CSS or a URL: the feature builds styles only from its own preset table and clamped numbers.
* **`kind:"photo"` (2026-12-10).** The same body plus the media reference of an encrypted JPEG in the ordinary media pipeline (docs/MEDIA.md; upload first, the message second): `mediaId` (lowercase UUID), `key` (43 base64url chars), `noncePrefix` (11), `ctSha256` (43), `mime` EXACTLY `image/jpeg`, `size` integer 1..1 200 000 (plaintext bytes; the app itself produces <= 900 KB, longest side <= 1920 px, metadata stripped), `w` / `h` integers 1..4096; `id` must be `""`; `pattern` is sent `false` and ignored; `thumb` is rejected. The same validators as photo messages are used (`decodeCommon`); anything else decodes as `unknown`; extra keys (`caption`, `bg`, `reply`, ...) are never copied. A receiver checks `size` against the cap BEFORE requesting the blob, streams it with per-chunk authentication, checks the length and SHA-256, re-checks that the bytes look like a JPEG (SOI marker, EOI at the end, exact size) and only then keeps them (sealed, on this device, once). `mediaId` is used in `/api/media/<uuid>` only after the UUID check; the bytes are only ever shown as a Blob object URL of type `image/jpeg`. The blob lives on the server by the ordinary media purge rule (MEDIA.md): a device that was added or restored after the purge never gets the photo and keeps the previous / default background until the next change (same as presets, whose rows do not move at all). Old clients see `unknown` ("Unsupported message").
* **Weight 1 since 2026-12-10 (was 0).** The row is stored and listed in history like any message (`loadLatest`, `stored` event, sequence dedupe, cursor). It is previewable (adds one unread, shows in the chat list as "Chat background changed" / "You changed the chat background", bumps activity, brings an archived chat back) but not deletable: it is not searched, `deleteMessagesForEveryone` answers `not-deletable` and `setReaction` answers `not-reactable`. Web Push cannot tell it from a message (same accepted limit as reactions, SECURITY.md).
* **Ordering rule for features.** Apply a received row iff its `seq` is greater than the seq of the row last applied AND its `at` is greater than the highest `at` already seen from that sender; then remember both. Lower-seq rows are ignored, so both peers (same seq order) converge; the `at` guard only drops a sender's own older change re-sent late by the outbox. Do not order across senders by `at` (a peer with a huge `at` could pin the value). The sender sets `at = max(now, last sent at + 1)`.
* **Preset ids (2026-12-14).** 20 ids exist: `sky dusk mint sand ocean berry forest peach slate aurora candy graphite` (the original 12, immutable: never renamed, removed or re-purposed) and `lagoon sunset lavender citrus night rose emerald cosmos`. A receiver accepts an id matching `^[a-z][a-z0-9-]{0,23}$` (within the 16-character wire cap above) as a preset; a client that does not know it shows the DEFAULT background (an older client for the 8 new ids; accepted). No wire change: the artwork (mesh gradient, pattern) is generated locally from the id.
* **Old clients** decode `wallpaper` as `unknown` and show an "Unsupported message" row (not hidden, as for reactions) and miss the background change.
* **Not guaranteed.** Direct chats only in the UI (group rows are ignored by the feature). Delivery is as reliable as any message but the value is not authoritative history: messages do not move to a new device or restore, so the shared background starts at the default there until the next change. Nothing stops a member from sending any value within the bounds; it only affects how that chat looks.

### 5g. Body kind `pin` (shared pinned messages)
`{"v":1,"t":"pin","id":<target clientMsgId, lowercase UUID>,"from":<target author userId>,"seq":<int 1..2^31-1>,"on":<bool>,"at":<int ms>}`. Ordinary sender-key message (no crypto change; the server stays blind and UNCHANGED); the pinner is the envelope-authenticated sender (no field). Direct chats and groups; any member may pin or unpin. Design: `docs/decisions/ADR-013-pinned-messages.md`.
* **Bounds (receiver, strict).** Only the five keys are read; `id` lowercase UUID; `from` 1..64 of `[A-Za-z0-9_.:-]` (same rule as `reply.from`, binds the pin to the target's real author as for reactions 5d); `seq` integer 1..2^31-1 (target seq, ordering / jump hint; the locally stored seq wins); `on` boolean (`false` = unpin); `at` integer 0..2^53-1 (sender clock, ms). Any failure decodes as `unknown`; extra keys (also `__proto__`) are never copied. No text snapshot of the target travels.
* **Pinnable targets** (`PINNABLE`): text, photo, file, voice and, since ADR-015, todo, poll, article, vnote. A feature ignores a row whose stored target has another author than `from`, is deleted, or is not pinnable.
* **Weight 0.** The row is stored and listed like any message (`loadLatest`, `stored` event, sequence dedupe, cursor) but is not previewable: no unread, no chat-list preview, no activity bump, no un-archive, no local notification. It is not deletable (`not-deletable`) and not reactable (`not-reactable`). Web Push cannot tell it from a message (as for reactions, SECURITY.md).
* **Ordering rule for features** (`features/pins/model.ts`). Per (sender, TARGET): apply a row iff its `seq` is greater than the row seq last applied for that target AND its `at` is greater than the highest `at` already seen from that sender for that target. Sender sets `at = max(now, last sent at + 1)`.
* **Old clients** decode `pin` as `unknown` and show an "Unsupported message" row.

### 5h. Body kind `gphoto` and `meta{op:"photo"}` (group photo)
`{"v":1,"t":"gphoto","avatar":<""|base64 JPEG>,"at":<int ms>}`. Ordinary sender-key message (no crypto change; the server stays blind and UNCHANGED, it has no group-photo concept and no new endpoint); the author is the envelope-authenticated sender. GROUP chats only; the photo is a profile-photo-sized image (128x128 JPEG, metadata stripped, produced by the same editor as the profile photo) carried INLINE like the profile `avatar`, not through the media pipeline.
* **Bounds (receiver, strict).** Only `v`, `t`, `avatar`, `at` are read. `avatar` is `""` (= photo removed) or passes `isValidAvatar` exactly as a profile photo does (standard base64, padded, <= 24 000 characters, decodes to a JPEG: FF D8 FF ... FF D9; no data URL, SVG, PNG); `at` is an integer 0..2^53-1 (sender clock, ms). Any failure decodes as the lenient `unknown` kind; extra keys (also `__proto__`) are never copied.
* **Authorization (receiver).** Honoured only if the chat is a group, the authenticated sender is an ACTIVE member whose role is `admin` in the RECEIVER'S member records at the moment the row is processed (roles come from the server's `chat_state` and `member{promoted|demoted}` frames, the same trust as for renaming the group), and the sender is not myself. A plain member, a departed member and a demoted ex-admin are ignored silently. This differs from `wallpaper` (ADR-007, "known edge": any member could send it); nothing here is accepted from a non-admin. Limit: a server that lies about roles could make a member look like an admin to a client; it still cannot forge a message from a member (envelope signature). If an admin's `gphoto` is processed before the `promoted` frame that made them admin (a race between the REST push and the sender's first message on another connection) it is ignored and the sender has to repeat the change.
* **Ordering.** The receiver keeps `photoAt` (the `at` of the change it holds). A row is applied iff `at` > `photoAt` (strict); removal (`avatar:""`) stores a dated tombstone (`photo` cleared, `photoAt = at`) so an older or re-sent photo cannot resurrect it. The sender sets `at = max(now, photoAt + 1)`, so its own change always wins over what it knows. Ties and cross-admin clock skew resolve by this rule only (an admin with a clock far in the future can block later changes by others until they pick a larger `at`: accepted, admins are trusted).
* **New members.** History is not served to a newcomer, so an admin hands the current photo over: `{"v":1,"t":"meta","op":"photo","avatar":<valid photo, never "">,"at":<photoAt of that photo>}`, same validation, authorization and ordering as `gphoto`, but a `meta` row (hidden: no line, no unread, no preview). It is queued when a member becomes trusted: by the inviter if the inviter is an admin (`how = proof`), otherwise by the admin with the smallest user id among the active admins (`how = vouch`), so normally one copy per newcomer. Limits: it needs an admin online with the photo; a group whose admins all stay offline delivers the photo only when one of them comes back (the hand-over is queued then); a photo removed before the newcomer joined is simply absent. Old clients cannot decode a `meta` with an unknown `op` (a `BAD_BODY` failed row at worst, no unread) and miss the photo.
* **Weight 1, previewable.** `gphoto` rows are stored and listed in history like any message but drawn as a centred service line ("Alice changed the group photo", "You changed the group photo"), not a bubble. They are PREVIEWABLE: one unread, chat-list text "Group photo changed" / "You changed the group photo", activity bump, an archived chat returns. Not deletable, reactable or searched. Web Push cannot tell it from a message (same accepted limit as reactions, SECURITY.md). Old clients decode `gphoto` as `unknown` ("Unsupported message") and miss the photo.
* **At rest.** The photo and its short hash are sealed in the chat record together with the group name (the same blob), never in the readable part of the record.

### 5i. Body kinds `todo` and `todo_op` (checklist), hidden events, `h:1`
Design: `docs/decisions/ADR-015-cards-commands.md`. Ordinary sender-key messages (no crypto change; the server stays blind and UNCHANGED). Strict decoders in `engine/body.ts`: only the known keys are read, nothing of the sender's objects is copied (also `__proto__`), any failure decodes as `unknown`.
* **`todo` (visible, weight 1).** `{"v":1,"t":"todo","title":<0..200>,"items":[{"id":<[a-z0-9]{1,8}, unique>,"text":<1..200>}] (1..50),"shared":<bool>}` plus the optional `reply` / `fwd` extras of 5b. `title:""` is shown as the localized "Checklist". `shared:true` = any member may tick and add rows; only the author ever edits (`set`).
* **`todo_op` (hidden event, weight 0).** `{"v":1,"t":"todo_op","id":<todo clientMsgId>,"from":<todo author userId>,"at":<int ms>,"h":1,` then one of `"op":"check","item":<id>,"on":<bool>` / `"op":"add","items":[1..10 items]` / `"op":"set","title":<0..200>,"items":[1..100 items]}`. `from` binds the event to the target's real author (as 5d / 5g); `at` = sender clock, `max(now, last at sent in the chat + 1)`; `h` MUST be 1 (a body without it is invalid and draws as "Unsupported message"). The acting member is the envelope-authenticated sender.
* **Hidden unknown (`h:1`).** An unknown kind that carries `"h":1` (and a malformed `todo_op` / `vote` that carries it) decodes as `{"v":1,"t":"unknown","h":1}`: stored, sequenced and carried by `stored`, but weight 0 and never listed (`loadLatest`, `loadBefore`, `findMessage`, the outbox view skip it, like `reaction` and `delete`). Every event kind sends `h:1` now so that FUTURE event kinds stay quiet on today's clients. An unknown kind without `h:1` is listed as "Unsupported message" as before.
* **Receiver rules (feature `features/cards/model-todo.ts`, pure).** An event counts only if its target is a stored, readable, not deleted `todo` in the SAME chat whose real author equals `from`. `set`: the target author only. `check` / `add`: the author, or any member when `shared`. State is one check slot per (todo, item) (the highest `seq` of an effective op wins; the UI shows who ticked) plus the ordered structure (`add` / `set` replayed in `seq` order). `set` replaces title and rows: ids that survive keep their tick, removed ones lose it, new ids start unchecked (also an id that is removed and added again later: a tick counts only for an item incarnation that existed at its `seq`). `add` skips an id that already exists; the list never exceeds 100 items (an overflowing `add` adds as many rows as fit). A `check` for an unknown item does nothing.
* **Ordering.** Per (sender, slot) an op is effective iff its `at` is greater than the `at` of every effective op of the same sender with a lower `seq` in that slot (a late retry of an older op carries a lower `at` and is dropped); across senders the highest `seq` wins; `at` is never compared across senders. The receiver keeps the effective chain per (slot, sender) sorted by `seq` and evaluates the rule on it, so, BELOW the caps listed next, the result is the same whatever order rows arrive in (also late-decrypted ones); past a cap the result may depend on arrival order. Bounds per card: 6 ops per (check slot, sender), 600 check ops, 300 slots; the structure log (`add` / `set`) is never trimmed but a non-author sender keeps at most 100 such ops (later ones are refused; the sender-side API answers `LIMIT`), while the author is never refused: when his log is full everything up to his 51st-newest op is folded into one snapshot `set` (same replay result, tick incarnations kept); a sender may tick at most 20 item ids that no row, `add` or `set` introduced (a tick that overtook its `add`), so a member cannot fill the slots with junk ids; 500 cards with state per chat, and when that is exceeded the least recently touched card is dropped and the catch-up cursor is reset so the next scan rebuilds it from the stored rows. The junk-id budget is the one place where the result can depend on arrival order (only for senders over the budget). Pending bytes are counted in UTF-8 and a sender device may hold at most a quarter of the 1 MiB budget.
* **Pending.** Events whose target is not stored (yet) wait: 2000 per chat, 100 per sender device, 120 days (server `ts`), 1 MiB of body bytes; they fold when the target arrives. Deleting the target for everyone purges its state and its waiting events; later events for it are dropped.
* **Kinds and rules.** `todo` is PREVIEWABLE (unread, preview = title, notification), DELETABLE (author, delete-for-everyone: later events are ignored, state is purged), REACTABLE, PINNABLE, QUOTABLE and forwardable (a forward is a fresh unchecked copy of the current rows with `fwd`, sent by the forwarder as author). `todo_op` is none of those. Search indexes the title and the rows as sent (later `set` / `add` are not re-indexed).
* **Old clients** show every `todo` as "Unsupported message" and (they predate `h:1`) every `todo_op` / `vote` as an extra "Unsupported message" row until updated; each event also wakes the service worker (SECURITY.md).

### 5j. Body kinds `poll` and `vote`
* **`poll` (visible, weight 1).** `{"v":1,"t":"poll","q":<1..300>,"opts":[<1..100>] (2..10),"multi":<bool>}` plus an optional `reply` (a poll never carries `fwd` and is NOT forwardable: a copy would not carry the votes).
* **`vote` (hidden event, weight 0).** `{"v":1,"t":"vote","id":<poll clientMsgId>,"from":<poll author userId>,"at":<int ms>,"h":1,` then `"ch":[<unique option index 0..9>] (<= 10, [] = take the vote back)` or `"end":true}` (exactly one of the two).
* **Receiver rules (`features/cards/model-poll.ts`).** Same target rule as 5i (stored `poll`, same chat, real author == `from`, not deleted). One slot per (poll, voter): the voter's highest-`seq` effective ballot wins. `ch` must be valid for the poll: every index below the option count, unique, at most one when `multi` is false; an invalid ballot is ignored. `end` counts only from the poll author; the earliest effective `end` closes the poll and every ballot with a `seq` above it is ignored (a ballot sequenced before it counts even when it is delivered later). Tallies are computed on the receiver; voters are always visible (no anonymity: every member sees who chose what). The UI shows results after you voted, after the close, and always to the author. Same `at` / pending / delete rules as 5i.
* **Kinds.** `poll` is PREVIEWABLE (preview = the question), DELETABLE, REACTABLE, PINNABLE, QUOTABLE, not forwardable. `vote` is none of those. Search indexes the question and the options.

### 5k. Body kind `article`
`{"v":1,"t":"article","title":<1..200>,"md":<1..50000 UTF-16 units>}` plus the optional `reply` / `fwd`. The WHOLE body must fit `MAX_BODY_BYTES` (60 000 bytes; the sender gets `MESSAGE_TOO_LARGE`, a receiver decodes a larger one as `unknown`). Markdown is data: it is rendered by the hand-written renderer of ADR-015 (no raw HTML, links only http / https / mailto, images never fetched). Weight 1 (preview = title), DELETABLE, REACTABLE, PINNABLE, QUOTABLE, forwardable (copy). Search indexes the title and the first 20 000 characters of `md`.
* **`article_op` (hidden event, weight 0; added 2026-12-15, no protocol version bump).** The author edits an article: `{"v":1,"t":"article_op","id":<article clientMsgId>,"from":<article author userId>,"at":<int ms>,"h":1,"op":"set","title":<1..200>,"md":<1..50000>}`; the WHOLE body must fit `MAX_BODY_BYTES` (sender: `MESSAGE_TOO_LARGE`; receiver: decodes as a hidden `unknown`). Modelled exactly on `todo_op set` (5i): `from` binds the event to the target's real author, `at` = sender clock `max(now, last at sent in the chat + 1)`, `h` MUST be 1, the acting member is the envelope-authenticated sender. **Receiver rules (`features/cards/model-article.ts`, pure):** counts only if the target is a stored, readable, not deleted `article` in the SAME chat whose real author equals `from`, and only from the author; one slot, the author's highest-`seq` effective `set` wins (same per-sender `at` guard and arrival-order independence as 5i; the newest 3 `set` rows per card are kept, older ones are not needed once a newer one exists). Rows that arrive before their target wait in the pending queue like every card event. Effect: the bubble, the reader and a forward show the edited title and text; the original `article` row is unchanged (reply quotes, the chat-list preview, notifications and the search index keep the text as first sent, like later `set` of a checklist). Deleting the article purges its edits. Older clients decode the event as a hidden unknown row and keep showing the original text. The server stays blind and unchanged.

### 5l. Body kind `vnote` (round video message)
`{"v":1,"t":"vnote", <the media reference of voice 5b / MEDIA.md: mediaId, key, noncePrefix, ctSha256, mime, size, optional thumb>, "duration":<number 0..150 s>,"side":<int 96..720>}` plus optional `reply` / `fwd`. `mime` must match `^video/(mp4|webm)(;codecs=...)?$` (the same character set as any media mime), `size` 1..24 MiB (checked before the blob is requested), `thumb` the usual tiny JPEG (a 64 px first frame). The video is an ordinary encrypted media blob (upload first, message second); the circle is made by the player (`object-fit: cover`), `side` only says how big the square source is. Weight 1 (preview = duration, the UI adds the localized label), DELETABLE (delete-for-everyone also purges the media blob and the local cache: `mediaIdsOf`), REACTABLE, PINNABLE, QUOTABLE, forwardable (re-encrypted like voice). No search text.

### 5f. Body kind `xfer` (direct transfer offer)
`{v:1, t:'xfer', xferId, key, name, size}`: `xferId` 8..40 chars `[A-Za-z0-9_-]` (the relay call id of an attempt is `xf:` + `xferId` + `.` + an 8..16 char attempt tag chosen by the accepting side, <= 64 chars in all), `key` 43 chars base64url (32 bytes, seals the signalling like a call key), `name` 1..255 chars, `size` integer 0..2^53-1 (bytes). Anything malformed decodes as `unknown`. Weight 1 (unread, preview "Direct transfer: <name>", activity), deletable for everyone and reactable like a file. The transfer itself is not part of the message layer (docs/TRANSFER.md). Old clients show it as an unsupported message.

### 5b. Optional body fields `reply` and `fwd` (text, photo, file, voice, todo, article, vnote; poll: `reply` only)
Plaintext body fields, inside the sealed envelope (no crypto change, the server stays blind and unchanged):
```
reply: { "id": clientMsgId (lowercase uuid), "from": userId (1..64 chars of [A-Za-z0-9_.:-]), "seq"?: integer 1..2^31-1 }
fwd:   { "name": string }     // snapshot of the ORIGINAL sender's display name, nothing else
```
* **Compatibility.** Both are optional extras on `{"v":1,"t":"text","text":...}` and on photo/file/voice bodies. An old client decodes the body, shows the text/attachment and ignores the extra keys, so nothing is lost (the quote and the "Forwarded from" header just do not show). A message without them is byte-identical to before.
* **Validation (receiver, `engine/body.ts`).** Strict type checks on the known keys only; unknown keys inside `reply`/`fwd` are never copied (no prototype pollution: a fresh object is built). **A malformed, wrongly typed or oversized `reply` or `fwd` is dropped; the message itself is always kept.** `fwd.name` is stripped of control, bidi and zero-width characters, whitespace is collapsed and trimmed, the result must be 1..64 code points (raw input over 256 UTF-16 units drops the field). The sender uses the same code (`normalizeExtras`) and gets `BAD_ARGUMENT` instead of a silent drop.
* **`reply` is resolve-only.** Nothing but the reference travels: the receiver looks `id` up in its own store, IN THE SAME CHAT (also in its outbox for own messages without a seq), and shows the quote only if the stored message is a readable message of a `QUOTABLE` kind (text, photo, file, voice and, since ADR-015, todo, poll, article, vnote) whose sender userId equals `reply.from` (the same rule as 5a). Anything else shows the neutral "Original message unavailable". A message deleted for everyone resolves to its tombstone and shows "Message deleted": deleting the original therefore removes the quoted content for everybody, and no content snapshot of the original ever exists in another message. `seq` is only a hint (the UI re-resolves by id).
* **`fwd` is sender-asserted.** The forwarder writes the name; nobody can verify it (see SECURITY.md). It carries no userId, avatar, device or timestamp. A forwarded message that is forwarded again keeps the ORIGINAL `fwd.name`; an own message is forwarded with the forwarder's own display name. A forward never carries the `reply` of the original. Attachments are not shared between chats (blobs are bound to their chat): the forwarder downloads, decrypts and re-encrypts them with a NEW key and nonce prefix and uploads them to the target chat (a normal media send).
* **Vectors.** `PROTOCOL-vectors.json` covers the crypto envelope only, not body encodings; the decoding rules are covered by `engine/body.test.ts` (table tests: valid, wrong types, huge strings, `__proto__`, extra keys, old format unchanged) and `engine/reply.test.ts`.

### 5c. Body kind `profile`: name and photo
Plaintext body: `{"v":1,"t":"profile","name":string (<= 200 chars),"avatar"?:string}`. Sent by each user into chats on change, on chat creation and on joining. The body is UNCHANGED by lazy sync: a **light** profile has no `avatar` field (or `avatar:""` for a removal) and is under 1 KB, a **heavy** one carries the photo. A light profile means "name changed, photo as you have it"; senders push the photo at once only to their most recently active chats and lazily to the rest (see CLIENT-ENGINE.md "Profile sync"). A receiver applies a profile only if the message's server timestamp is not older than the last one it applied for that user. No crypto change, the server stays blind and unchanged (it only ever sees the sealed envelope).
* **`avatar` semantics.** Raw standard base64 (RFC 4648, padded, no whitespace) of ONE JPEG: never a `data:` URL, never a URL, never another type. **Absent = unchanged** (what old clients send, so they never erase a photo). **`""` (empty string) = the photo was removed.** Anything else is a photo that replaces the previous one. A current client always sends the field: the photo, or `""` when it has none.
* **Size.** The string is at most **24,000 characters** (hard cap; the sender makes a 128x128 JPEG, typically 3-12 KB, quality lowered until it fits). The whole body stays far below the 60,000 byte client body cap and the 64 KiB envelope cap. Because the profile is re-sent into EVERY active chat on change, the photo is deliberately tiny (N chats x its size); rapid changes are coalesced (only the latest stored profile is sent again).
* **Validation (receiver, `engine/body.ts::isValidAvatar`).** A string; characters only `A-Za-z0-9+/` plus up to two `=` at the end; length a multiple of 4 and <= 24,000; decodes to bytes that start with `FF D8 FF` and end with `FF D9`. A PNG, SVG-as-base64, a `data:` prefix, url-safe base64, truncated or oversized data fails. **A failing avatar is dropped while the profile message is kept**: the name still applies and the previous photo stays. Only after validation does the UI build `data:image/jpeg;base64,<string>` itself.
* **Whose photo.** The receiver stores it under the AUTHENTICATED sender (the user whose verified device signed the envelope), exactly like the name: there is no userId field in the body and none is read. A member cannot set another member's photo.
* **Storage.** Local only, in the sealed contact record (`contacts`, sealed together with the name); never fetched from the server. Server retention (30 days) therefore does not affect it. Forwards never carry an avatar (5b).
* **Ordering.** Per user the receiver keeps the server `ts` of the newest profile applied (`profileTs`); a profile with an older `ts` is ignored, whatever order it is processed in.
* **Compatibility.** Old clients decoded `avatar` as an unused string and ignored it: they keep working and show initials. New clients treat an old `profile` (no `avatar`) as "name only, photo unchanged".
* **App version (optional, ADR-011).** `{"v":1,"t":"profile","name":...,"app":"v1.7.1","b":"a1b2c3d4"}`: `app` is the sender's release tag (`dev` for an untagged build), `b` the first 8 hex characters of its build id. Each is 1..32 characters of `[A-Za-z0-9._+-]`; the receiver (`engine/body.ts::decodeApp`) drops an invalid `app` together with `b`, an invalid `b` alone, and keeps the profile (name, photo) either way. Sent in every profile item (light and heavy) and re-sent once per build per chat (a new build bumps the profile `rev`). The receiver stores `app`, `appBuild` and the server time it learned them (`appAt`) on the contact; a profile without `app` leaves what it knows untouched. Old clients build the profile from the known fields only, so the extra fields are ignored and the profile is still applied. Shown as text only. Sealed like the rest of the profile: the server never sees it.
* **Profile background (optional, ADR-016).** `{"v":1,"t":"profile","name":...,"bg":"fx-aurora"}`: `bg` is the id of ONE built-in background the sender chose for their profile and agreed to show their contacts: a wallpaper preset id (still or animated `fx-*`, `model.ts` PRESETS) or `c-<palette id>` (a palette colour, `c-azure`...; the prefix keeps the two id spaces apart) or a seasonal id `pf-<season>-<n>` with `<season>` one of `autumn winter spring summer` and `<n>` = 1..3 (12 ids: `pf-autumn-1`..`pf-autumn-3`, `pf-winter-1`..`-3`, `pf-spring-1`..`-3`, `pf-summer-1`..`-3`; added 2026-12-15, no protocol version bump). The four bare ids `pf-autumn pf-winter pf-spring pf-summer` of v1.12.0 stay valid and mean variation 1 of their season; the picker now writes the numbered ids. The id does not say light or dark: the viewer's own theme kind picks the light or dark rendering of the same id (4 seasons x 3 variations x 2 kinds = 24 looks, all drawn locally). An older client that does not know a `pf-*` id (a v1.12.0 client does not know the numbered ones) decodes it to `""` and shows no background (the profile still applies); the legacy ids stay valid on the wire and keep rendering, but the picker offers only None + the seasons. At most 16 characters of `[a-z0-9-]` starting with a letter; `""` = none / retracted. **Absent = unchanged** (an old client, or the sender never shared one). The sender includes it only while "Show my background to my contacts" is ON (the switch defaults to ON while nothing has been saved yet; an existing choice keeps its value; nothing is sent when it is off). When it is turned off or the background cleared, the sender sends `bg:""` once (a retraction) ONLY into chats that were actually sent an id (per-chat marker `profSent.bg`, cleared when the retraction is queued); every other chat gets no `bg` key at all, before and after. Choosing a background with sharing off changes nothing on the wire. It rides the existing profile sync: a change of the shared value bumps `rev`, every chat that is behind gets one light profile (no photo). Receiver (`engine/body.ts::decodeBg`, table `engine/profilebg.ts`): a non-string or malformed value is dropped (the profile still applies, the stored value stays); a well-formed id this build does not know (a newer client's) is stored as none; only ids of the table are ever stored, and the UI maps them to art from its OWN tables (nothing from the wire reaches CSS or HTML). Ordering and authorization are those of the rest of the profile (newest server `ts` wins, the authenticated sender only). Stored sealed in the contact record (`{n,a,k,g}`), removed with the contact. Old clients build the profile from the known fields only and ignore `bg`. Not part of the device-move payload (the new device starts with no background and no sharing).

## 6. Sender-key distribution (SKD)
```
hdr  = 0x01 || 0x02 || chatId(16) || senderDev(16) || recipientDev(16) || spkId(u32) || E_pub(65)      (119 B)
ss   = ECDH(E_priv, SPK_D_pub)
k    = HKDF(ikm=ss, salt=E_pub || SPK_D_pub, info="skd-v1", L=32)
ct   = AES-256-GCM(k, nonce(12 random), aad=hdr, chatId(16) || skId(u32) || nStart(u32) || CK_nStart(32))   (72 B)
sig  = ECDSA-Sign(IK_sender, hdr || nonce || ct)
wire = hdr || nonce || ct || sig        (267 B, exact)
```
Sealer first verifies the recipient's `spk_sig` under the recipient's trusted IK. Opener verifies `sig` under the sender's
trusted IK, checks `recipientDev`/`spkId` match its own, decrypts, and checks the inner `chatId` equals the header `chatId`. The opener also requires header `chatId`/`senderDev` to equal the caller's expected values (the signature alone only proves the sender IK signed them).
The ephemeral key and nonce are injectable only in test APIs.

## 7. Media (STREAM)
Per file: key `K` (32), `noncePrefix` (8). Plaintext split into 64 KiB (65536 B) chunks; all but the last are exactly 64 KiB, the last is
1..65536 B (or 0 B when the file is empty: one empty final chunk). A file whose size is a non-zero multiple of 64 KiB ends with a full final chunk.
Chunk `i` (u32, from 0): `nonce = noncePrefix || u32(i)`, `AAD = "media-v1" || u32(i) || final(1 B: 0x01 last, else 0x00)`,
`ct_i = AES-256-GCM(K, nonce, AAD, chunk)`. Ciphertext = concatenation of `ct_i` (each 65552 B except the last). Non-final chunks must be exactly 65552 B of ciphertext (rejected otherwise). The decryptor derives
`final` from position (last piece of the ciphertext), so truncation at a chunk boundary, reordering, and extension all fail authentication.

## 8. Invite and join proof
`code = base64url_nopad(inviteId(16) || secret(16) || fpPrefix(16))` (64 chars; strict decoder rejects padding, other alphabets, non-canonical forms).
`fpPrefix` = first 16 B of the inviter's `fp`; the invitee must reject a bundle whose IK does not match.
`proof = HMAC-SHA256(secret, "join-v1" || inviteId(16) || chatId(16) || fp_invitee(32))`; verified in constant time.

## 9. Safety number
`h = SHA-512("sn-v1" || min(fpA,fpB) || max(fpA,fpB))` (bytewise lexicographic min/max). Take `h[0:30]`; each consecutive 5 bytes (big-endian
40-bit integer) mod 10^10, zero-padded to 10 digits, gives two groups of 5 digits: 6 x 10 = 60 digits = 12 groups, displayed separated by single spaces.
QR payload (resolved ambiguity): the ASCII string `"sn1:" + 60 digits` (no spaces); peers compare payloads in constant time.

## 10. Local data key (LDK) wrap
`blob = 0x01 || iterations(u32) || salt(16) || nonce(12) || AES-256-GCM(k, nonce, aad="ldk-v1"||u32(iterations)||salt, LDK(32))` (81 B),
`k = PBKDF2-HMAC-SHA256(NFKC(passphrase) as UTF-8, salt, iterations, 32 B)`. Production default 600000 iterations; the count is a parameter
(tests use 50-1000). Unwrap accepts `minIterations`..10,000,000 iterations from the blob; `minIterations` defaults to 600000 (tests pass an explicit small value).
The Go reference does not NFKC-normalise (vectors use ASCII passphrases).

### 10.1 Passkey wrap (optional second wrap of the SAME LDK; client-only, never sent to the server, no Go reference)
`blob = 0x02 || nonce(12) || AES-256-GCM(k, nonce, aad, LDK(32))` (61 B). `k = HKDF-SHA256(ikm = PRF.first (32 B), salt = 32 zero bytes, info = "ldk-prf-v1")`.
`aad = ascii("ldk-prf-v1") || u16be(len(credId)) || credId || utf8(rpId) || salt`. `PRF.first` is the WebAuthn `prf` extension output for `eval.first = salt`
(32 random bytes, stored next to the blob). Stored in `meta.device.ldkPasskey = {v:1, credId, rpId, salt, blob, backedUp, createdAt}` (`backedUp` = authenticatorData BS flag at
creation). Implementation: `web-ui/src/crypto/ldkPrf.ts`. The passphrase/PIN wrap of section 10 stays mandatory.

## 11. Ambiguities resolved (conservative readings)
1. "max skip 2000": gap `n - next <= 2000` accepted (inclusive); 2001 rejected.
2. Skipped-store bound: at most 2000 entries, oldest counter evicted (the architecture text bounds only the gap).
3. AES-GCM tag/ciphertext layout: tag appended (WebCrypto/Go default).
4. Plaintext bound 4 MiB and media buffer helper bound 512 MiB are implementation limits, not wire constraints.
5. Signature failure is checked before any chain derivation, so unauthenticated input cannot move receiver state.
6. Chain exhaustion at `n = 2^32-1` is refused rather than wrapping.
7. Safety-number QR payload format and LDK blob layout were unspecified; defined above.
8. ECDSA signatures are randomised (WebCrypto and Go); vectors/tests compare only the deterministic parts and verify signatures.

## 12. Vector file and interop
- `docs/PROTOCOL-vectors.json` is generated by Go: `cd backend/internal/e2eref && go generate ./...` (runs `gen/main.go`).
  Everything except ECDSA signatures is deterministic (fixed scalars, injected ephemeral key and nonce). Go test
  `TestVectorsFileUpToDateAndValid` regenerates in memory, compares all non-signature fields to the committed file and verifies/decrypts
  every signed item in it. All values are lowercase hex unless noted. Sections:
  `chain` (ck0, steps n=0..5 with mk/ck_next/aes_key/nonce, `skip` for n=2000), `padding`, `message` (fixed IK/ids, cases incl. empty, 255/256/257,
  unicode, n=2000 accepted, n=2001 `expect_ok=false`; `envelope_unsigned_hex` + randomised `sig_hex`), `spk`, `skd` (fixed ephemeral/nonce),
  `media` (pattern `byte j = (j*7+3)&0xff`; per-chunk and whole ciphertext SHA-256, small cases with full hex), `fingerprint`, `safety_number`,
  `invite`, `proof`, `ldk` (1000 iterations).
- Go -> TS: `web-ui/src/crypto/vectors.test.ts` consumes the vectors (TS seal output must equal Go's except the 64-byte signature; Go signatures verify).
- TS -> Go: `web-ui/src/crypto/interop.test.ts` creates fresh TS artefacts and, with `WRITE_FIXTURES=1`, writes
  `backend/internal/e2eref/testdata/ts-fixtures.json` (committed); Go test `TestInteropTSFixtures` opens all of them. Regenerate with
  `cd web-ui && WRITE_FIXTURES=1 npx vitest run src/crypto/interop`.

## 13. Call signalling labels (S7)
Stored call invite body: `{"v":1,"t":"call","callId","callKey","video","hb":1?}`. `hb:1` is optional (absent = an older caller): the caller sends a sealed `ring` relay frame every 5 s while the call rings and the callee ends the ring as missed after 15 s without a valid frame. Decoders accept `hb` only when it is exactly the number 1 and otherwise drop it (the call itself stays valid); old decoders drop it. No new frame type: `ring` already existed and is ignored by receivers in every state.
**Transport ack (not sealed, no crypto).** Clients that send `caps:["cs"]` in the WebSocket `hello` (optional field; old servers/clients ignore it) answer every received relay `call` frame with `{"t":"call_seen","callId"}` before any decryption. It carries only the callId the server already relays; it decides whether the callee's wake-up push is sent (PUSH.md). Nothing is added to the sealed blob.

Ephemeral `call` relay frames (see docs/CALLS.md): blob = `ver(2) || seq(u32 BE) || ct+tag || sig(64)`.
- `call-v2`: HKDF salt (`key = HKDF-SHA256(callKey, salt="call-v2", info=callId)`) and AAD prefix. AAD = `"call-v2" || len(callId)(1) || callId || len(senderDeviceId)(1) || senderDeviceId || dir(1) || seq(u32)`; dir 0 = caller to callee, 1 = reverse (implied by role, never sent).
- Nonce (12 B) = `SHA-256("call-nonce-v2" || senderDeviceId)[0..4] || seq(u32) || dir(1) || 0 0 0`.
- `call-sig-v2`: signature (ECDSA P-256 P1363, sender identity key) over `"call-sig-v2" || AAD || ct+tag`.
- `call-v1` / `call-sig-v1` (version byte 1, nonce without device id, never shipped to users) are retired: v1 blobs are rejected as unsupported.
- Receive rule: `seq` strictly increasing per direction; signature verified before decrypt; the peer key is the contact's pinned identity key and device.
- Signal plaintext (JSON inside the seal; `decodeSignal` in `web-ui/src/calls/signals.ts` is strict and returns null for unknown types, so old clients drop new types): `accept`, `decline`, `busy`, `hangup`, `restart`, `ring`, `ringing`, `direct`, `directok`, `directno`, `video`, `cam{off}`, `offer{sdp}`, `answer{sdp}`, `ice{c:[{candidate,sdpMid,sdpMLineIndex}],end?}`. SDP at most 20,000 characters; at most 32 candidates per `ice` frame, each at most 600 characters.
- ADR-006 additions (all optional, old peers ignore them): `v:2` on `accept`, `offer` and `answer` (informational: marks an upgraded client; accepted only when exactly the number 2, otherwise dropped). New signal type `ringing` (callee to caller, sent once when the incoming screen shows; the caller then shows "Ringing" instead of "Calling"). `ice` with `end:true`: sent after the end-of-candidates marker; the sender resends ALL its local candidates of the current ICE generation in chunks of at most 32, the last chunk carrying `end:true` (an empty `c:[]` with `end:true` when it has none). Receivers just add candidates; duplicates are harmless.
- `cam` (2026-12-11, either side, exactly `{"t":"cam","off":true|false}`): "my camera is switched off / on". A disabled video track still delivers black frames, so the peer uses this to show the avatar instead of a black picture (full screen on the web). Reset to "on" when a video section arrives. Old clients drop it (they keep the black picture).
- `video` (2026-12-10, callee -> caller, exactly `{"t":"video"}`): "I switched my camera on mid-call, please offer again with a video section" (docs/CALLS.md, camera during a call). Only meaningful in an established call; a repeat within 3 s is ignored. Old clients drop it.
- ADR-008 additions: signals `direct` (caller -> callee only), `directok` and `directno` (callee -> caller); each is exactly `{"t":"direct"}` / `{"t":"directok"}` / `{"t":"directno"}` with no other fields (extra fields are dropped by `decodeSignal`). Old clients drop the unknown types. Rules: `direct` is sent only by the caller, once per call (one resend after 2 s), first connect only, when the user's `calls.fallback` switch is on and the server sent a valid `stun` list in `GET /api/turn` (optional field, 0..2 entries of `stun:host:port` or `stuns:host:port`, no query). The callee answers at most 3 times per call, with one fixed answer; `directok` is only valid as the answer to our own `direct` and is ignored otherwise (also after a 3 s timeout, after a `directno`, in reconnects, after the call ended). They ride the normal seal (seq, signature, replay rule); `direct` is not kept for a later resend when the relay is offline. After mutual agreement both peers widen their local ICE configuration and the caller restarts ICE with an ordinary new offer (new `a=ice-ufrag`, same DTLS fingerprint); nothing else about the SDP format changes.
- Resends: every resend of a frame (offer, answer, accept, candidates, a frame that failed to send) is a NEW seal with a NEW `seq` and, for offer/answer, an identical SDP. A seq is never reused, so the strictly-increasing receive rule and the AEAD nonce uniqueness are unchanged; the receiver recognises a duplicate offer/answer by its unchanged `a=ice-ufrag` (not by seq) and the DTLS fingerprint pin is checked on every offer/answer. See CALLS.md "Protocol" for the timing.

## 14. Continuity links (phase 2 of move/recovery; backend foundation)
A continuity link is a statement, signed by the previous key, that a user's account continues on a new device and identity key. The server stores and republishes links; it holds no key that could sign one. Producers (recovery code, QR move) are later phases; this section pins the bytes.

Encodings. `userId`, `oldDeviceId`, `newDeviceId` are the 16 raw bytes of the UUID (the same as `deviceId` elsewhere in this file; the REST/WS JSON carries the text form, the link carries the raw bytes). Points are 65 B uncompressed, signatures 64 B IEEE-P1363, `ts` is u64 big-endian milliseconds since the epoch. On the wire (JSON) every binary field is unpadded base64url.

```
link = 0x01 || kind(1) || userId(16) || oldDeviceId(16) || newDeviceId(16) || IK_new(65) || ts(u64)     123 bytes
       kind: 0x01 move, 0x02 recovery
move:     sig = Sign(IK_old, "cont-v1" || link)                  verified under the OLD device's identity pub
recovery: sig = Sign(RK,     "cont-v1" || link)                  verified under RK_pub taken from rka
          rka     = 0x01 || userId(16) || deviceId(16) || RK_pub(65) || ts(u64)       106 bytes (recovery-key attestation)
          rka_sig = Sign(IK, "rk-v1" || rka)                     IK = identity key of the device named in rka (a device on the chain)
```
Verification (all must hold): lengths and version byte; kind byte equals the stored kind; for recovery `rka.userId == link.userId`, `rka.deviceId` is the attesting device whose IK verifies `rka_sig`, and the link signature verifies under `rka.RK_pub`. A chain starts at the identity key a peer has pinned, each link's `oldDeviceId`/signing key must be the previous link's `newDeviceId`/`IK_new` (for recovery: the device named in `rka`), `ts` strictly increases, and the last `IK_new` must equal the key the server announces. Anything else is treated as an ordinary key change.

Server-side admission (`store.RebindDevice`): the link must repeat the request (userId, oldDeviceId = the user's ACTIVE device, newDeviceId, IK_new = the new identity pub), the signature chain must verify (move: against the stored identity pub of the old device; recovery: `rka.userId` must be the user and `rka.deviceId` must be the ACTIVE device or ANY EARLIER (retired) device of the same user, whose stored `identity_pub` verifies `rka_sig`; so a recovery code made before a move still works after it), `ts` must be strictly greater than the user's previous link and at most 10 minutes ahead of the server clock, and the new signed prekey must pass the usual `spk-v1` check. The old device row is retired, never deleted.

Wire: each member object of `chat_state` (hello, invite join, and the re-send after a rebind) may carry `"links":[{"kind":"move"|"recovery","link":"<b64>","sig":"<b64>","rka":"<b64>"?,"rkaSig":"<b64>"?}]`: the user's latest 8 links not older than 400 days, oldest first; the field is omitted when there are none (old clients ignore it). No new frame type and no new `member` op exist: after a rebind the server re-sends the existing `chat_state`.

Vectors: section `continuity` of `PROTOCOL-vectors.json` (fixed keys/ids/ts; randomised signatures `sig_hex`, `rka_sig_hex`): one move link, one recovery link with attestation, and `tampered_link` lists (wrong userId, wrong kind byte, wrong new device, wrong IK_new, wrong ts, truncated) that must FAIL under the committed signature. Generated by `backend/internal/e2eref/continuity.go`, verified by e2eref tests and by the production verifier (`backend/internal/continuity`).

Messages that were queued for the OLD device (`device_messages` addressed to it) are not delivered after a rebind: the retired device cannot be resolved (`AddDM` filters it, its bundle answers 404) and the rows are purged with the normal retention. Senders get `not_member`/a failed send and must send again after the peer's key change; history is never recoverable by design.

## 15. Recovery code and admin restore (phase 3)
An OPTIONAL recovery code lets the user continue the account on a new device after losing the only one; the operator can issue a one-time restore link as a fallback. The server never sees the secret.

Keys and wrap. The device creates a random recovery key RK (ECDSA P-256) and a random 128-bit `secret`. `rka` (section 14, 106 B) is signed by the device identity key: `rkaSig = Sign(IK, "rk-v1" || rka)`; `rka.deviceId` is the device creating the code (it must be the ACTIVE device when registering). Derivations (HKDF-SHA-256, empty salt, output length in brackets):
```
wrapKey = HKDF(secret, info = "rec-wrap-v1")  [32]       blob    = AES-256-GCM(wrapKey, iv(12) random, aad = "rec-v1" || userId(16 raw), RK pkcs8)   -> iv || ct||tag, at most 512 B
locator = HKDF(secret, info = "rec-loc-v1")   [32]       the server stores only SHA-256(locator) (UNIQUE)
```
Code format (client side only; the server never parses it). 32 characters of Crockford base32 (alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`, case-insensitive on input, `I L` read as `1`, `O` as `0`, `U` rejected) encoding 20 bytes `secret(16) || SHA-256("rc-v1" || secret)[0:4]`; shown as 8 groups of 4 separated by `-` or spaces. The 4-byte check catches typos before any request is made.

Wire. Every binary field is unpadded base64url, `deviceId`/`userId` are the textual UUIDs. Errors are `{"error":code}`.
```
PUT    /api/me/recovery   (session, Origin check)  {locator(32), rkPub(65), rka(106), rkaSig(64), blob(1..512)}
                          -> 200 {"exists":true,"createdAt":"<RFC3339>"}   replaces an earlier code of the user
                          400 bad_request (lengths) | 400 bad_attestation (version, userId != caller, deviceId != caller's ACTIVE device,
                          RK_pub != rkPub, bad rkaSig) | 409 conflict (locator belongs to another user) | 429 rate_limited
GET    /api/me/recovery   -> 200 {"exists":false} | {"exists":true,"createdAt":"<RFC3339>"}
DELETE /api/me/recovery   -> 204 (idempotent)

POST /api/recovery/start    (no session)  {locator(32)}
        -> 200 {"userId","activeDeviceId","blob","nonce"(32)}
        -> 404 {"error":"not_found"}   unknown locator, disabled or deleted user and a wrong-length locator: same status and bytes (an undecodable JSON body is `400 bad_request`)
        -> 429 rate_limited (5/h per client IP, 50/h in total)
POST /api/recovery/complete (no session)  {locator, nonce, link(123), linkSig(64), recoverySig(64), deviceId, identityPub(65), spk:{keyId,pub,sig}}
        recoverySig = Sign(RK, "recover-v1" || Origin header bytes || nonce)
        link        = kind 0x02 (section 14), userId = the account, oldDeviceId = activeDeviceId, newDeviceId = deviceId, IK_new = identityPub,
                      linkSig = Sign(RK, "cont-v1" || link)
        -> 200 {"userId","deviceId","role"} + the session cookie of the NEW device (flags as register)
        -> 400 bad_request (shapes) | 400 bad_signature (spk) | 400 bad_link (link does not match, ts) | 401 invalid_credentials (nonce unknown, used,
           expired or for another locator; bad recoverySig or linkSig) | 404 not_found (row gone, user disabled/deleted) | 409 conflict | 429
```
`nonce`: 32 random bytes, single use, 5 minutes, in memory, bound to SHA-256(locator) and kept in a store separate from the login nonces (a nonce of one can never be consumed by the other). It is consumed by the first `complete` that gets past the shape checks, whatever the outcome.

Client layouts (web, `crypto/recovery.ts`; the server never parses any of this). The blob is exactly `iv(12) || ciphertext || tag(16)`: no version byte, no length field, random 12-byte `iv`, AES-256-GCM with `aad = "rec-v1" || userId(16 raw)`, plaintext = the RK private key as PKCS#8 (138 bytes for P-256), so a blob is 166 bytes (limit 512). The AAD binds the blob to the account: a blob served for another `userId` does not open. `salt` of both HKDF calls is empty (the HKDF zero salt). The code is `base32(secret(16) || SHA-256("rc-v1" || secret)[0:4])`, big-endian 5-bit groups of the 20 bytes (exactly 32 characters, no padding), shown as 8 groups of 4 separated by a space; input is normalised by dropping whitespace and dashes, upper-casing, `O` to `0` and `I`/`L` to `1`; `U` and every other character is refused with its position, a wrong length with the count, a bad check with "checksum" (all before any request). RK is generated with `extractable: true` only so its PKCS#8 can be sealed once; the key object and the bytes are dropped (never stored, never logged), and on the new device the opened key is re-imported NON-extractable and used for two signatures (`linkSig`, `recoverySig`). The link `ts` is the device clock; the server accepts at most 10 minutes ahead and strictly above the previous link.

Client vectors (fixed, reproduced by `crypto/recovery.test.ts` and cross-checked with an independent implementation using Node `crypto`):
```
secret   = 031425364758697a8b9cadbecfe0f102
code     = 0CA2ADJ7B1MQN2WWNPZCZR7H0A6X5XCC        (shown 0CA2 ADJ7 B1MQ N2WW NPZC ZR7H 0A6X 5XCC)
wrapKey  = e2b23f3097a07e6a1f21d2c825922751632f654cada9e68e8e9fbf8b8937d6b1
locator  = ba69bf46274cc035b245adcc893cf01c66a05046ebed6bda36dbb1c7cc8daaa9
userId   = a0a1a2a3a4a5a6a7a8a9aaabacadaeaf        iv = 0102030405060708090a0b0c        pkcs8 = 00 01 02 ... 89 (138 bytes)
blob     = 0102030405060708090a0b0c132a67e3675d051a958b26e3222715a6a8fbdeee3ecffb23fd93b2c33f6e4920a082f43aa782dc8b814eb8628f034abc201657fcf1ac6ed2df2226041c687b3e3c334b76cfe66810dcafd43eb05cbb67a4497ebc4aab716a8b3d563553d428a409d21bc272fb48747c4c9058fb9d8b6d0e78c61e630253f687179cd583b4279f1384abdeff79301f1d689a792868e45e3aecda12580880a1e5af
```
The restored device starts empty: no history, no verification marks. It learns its chats from `chat_state` on hello; a chat first seen in that hello burst starts at the server's `lastSeq` (older messages were sealed to keys it never had), a chat first seen later starts at `joinedSeq` as always, and every member of a learned chat is `awaiting` (the server's list alone does not make anyone trusted).

Completion is ONE transaction (`store.RecoverDevice`): the recovery row is locked, the rebind of section 14 runs with `rka`/`rkaSig` taken from the stored row (the link signature must verify under the stored `rkPub`), the recovery row is DELETED (single use: the new device is expected to create a fresh code), the old device's sessions, prekeys and push subscription go, a session for the new device is created. After commit `NotifyDeviceChanged` re-sends `chat_state` (with the new `recovery` link) to the online co-members.

REMOVED (privacy: an operator must never be able to take over an account; only the owner's recovery code or a device move restores one). Formerly, admin restore: the token is 32 random bytes (b64url), only its SHA-256 is stored, one pending token per user (a new one replaces the old), 24 h. The web link is `<origin>/r#<token>`; the fragment never reaches a server. `restore/complete` consumes it and swaps the active device for the new one with NO continuity link and no signature other than the SPK check, so peers see the ordinary blocking key-change warning.

## 16. Moving the account to another device by QR (phase 4)
The NEW device shows a QR; the OLD device (logged in, unlocked) scans it in the app, the two agree a key through a server rendezvous that only ever holds ciphertext and public keys, and the old device signs a continuity link (section 14, kind move) and commits it. The server then retires the old device and activates the new one in ONE transaction (`store.RebindDevice`, kind move, the same admission rules as section 14) and hands the new device a sealed state package once. History does not move in v1.

QR payload (client only; the server sees just `rid`): `https://<host>/m#` + base64url(`0x01 || rid(16) || E_new_pub(65)`). The fragment never reaches a server. `rid` (16 random bytes, unique) and `moveToken` (32 random bytes, NEVER in the QR) are generated by the new device; the server stores only `SHA-256(moveToken)`.

Key agreement (client only; the server never sees `ss` or a key). `E_new` and `E_old` are fresh ECDH P-256 key pairs; `ss = ECDH(E_old, E_new)` (x coordinate, 32 B). HKDF-SHA-256 with `salt = rid` and the label as `info`:
```
K_ans = HKDF(ss, salt = rid, info = "move-ans-v1")  [32]      K_pkg = HKDF(ss, salt = rid, info = "move-pkg-v1")  [32]
answer  = iv(12) || AES-256-GCM(K_ans, iv, aad = "move-ans-v1" || rid, newDeviceId(16) || IK_new(65) || spkKeyId(u32 BE) || spkPub(65) || spkSig(64))   at most 512 B
package = opaque to the server (container format is the client's; recommended: iv(12) || AES-256-GCM(K_pkg, iv, aad = "move-pkg-v1" || rid, state)), at most 8 MiB
```
The new device chooses its own device id, identity key and signed prekey and sends them sealed in `answer`; the old device signs the link over exactly those values.

States: `open` (created) -> `offered` (old device bound, `eOld` published) -> `answered` (new device's sealed answer stored) -> `committed` (rebind done, package stored). Transitions happen once and only in this order. A session expires 10 minutes after creation; the commit extends the expiry to 10 minutes after the commit. An expired session behaves exactly like an unknown one (404). The package read deletes the whole row.

Wire. Binary fields are unpadded base64url, ids are textual UUIDs, errors are `{"error":code}`. `NEW` = header `Authorization: Move <base64url moveToken>`; `OLD` = the normal session cookie, which must be the user AND device that made the offer.
```
POST   /api/move                 (public, Origin check, 10/h per IP)  {rid(16), tokenHash(32)}
        -> 201 {"expiresAt":"<RFC3339>"} | 400 bad_request | 409 conflict (rid exists) | 429 rate_limited | 503 try_later (2000 live sessions)
POST   /api/move/{rid}/offer     (OLD session, 10/h per user shared with commit)  {eOld(65, valid P-256 point)}
        -> 200 {"ok":true} | 400 bad_request | 404 not_found (unknown/expired rid) | 409 bad_state (not open) | 409 move_active (the user has another live session) | 429 | 401
GET    /api/move/{rid}           NEW -> 200 {"state", "eOld"?}   (eOld from `offered` on)
                                 OLD -> 200 {"state", "answer"?} (answer from `answered` on)
        -> 404 not_found for anything else (wrong/missing credential, a non-party, unknown or expired rid, malformed rid); 429 when an authenticated party polls more than 1/s per rid (burst 3), or when one IP causes more than 120 failed party checks a minute
POST   /api/move/{rid}/answer    (NEW)  {answer(1..512)}  -> 200 {"ok":true} | 400 | 404 | 409 bad_state (not `offered`, or already answered)
POST   /api/move/{rid}/commit    (OLD session)  {link(123), linkSig(64), identityPub(65), deviceId, spk:{keyId,pub,sig}, package(1..8 MiB)}
        link = kind 0x01 (move), userId = caller, oldDeviceId = caller's ACTIVE device, newDeviceId = deviceId, IK_new = identityPub, linkSig = Sign(IK_old, "cont-v1"||link)
        -> 200 {"ok":true} | 400 bad_request (shapes, off-curve key, empty package) | 400 bad_link (link does not match the request, kind, signature, ts not above the previous link or > 10 min ahead)
           | 400 bad_signature (spk) | 404 not_found (unknown/expired, caller is not the offerer, user disabled/deleted) | 409 bad_state (not `answered`) | 409 conflict (device id exists)
           | 413 too_large (package > 8 MiB, or body above ~11.2 MB) | 429 | 401 (no session)
GET    /api/move/{rid}/package   (NEW)  -> 200 {"package"} once, only when `committed`; the row is deleted in the same statement; every other case, including a second read: 404
DELETE /api/move/{rid}           (NEW, or OLD before the commit)  -> 204 | 404; after the commit only NEW may delete (an unread package)
```
Commit is one transaction: the offer binding, the state and the expiry are checked, the rebind of section 14 runs (a bad link or prekey changes nothing), the package is stored, the state becomes `committed`. Afterwards `NotifyDeviceChanged` re-sends `chat_state` with the new `links` to the online co-members; the old device's sessions, signed prekeys and push subscription are gone (the commit response is still delivered). The new device then authenticates the normal way (`/api/auth/challenge` + `/api/auth/login`, signed with its new identity key); the retired device gets `401 device_retired`. A client that loses the package response cannot read it again (single read): it keeps the account (login works) but not the state; the old device should keep its local data until the new one confirms.

Limits: at most ONE live (unexpired) session per user (a second offer is refused with `409 move_active` until the first is read, deleted or expired); at most 2000 live sessions in total; the poll limiter is keyed by `rid` and applied only AFTER the caller proved to be a party (so unauthenticated traffic creates no per-rid state); failed party checks are charged to a per-IP limiter (120/min). Commit refuses a non-offerer, an unknown or expired rid and a wrong state BEFORE its body (up to ~11 MB) is read.

### 16.1 Mandatory client rules: the offer-first attack and the comparison code
The server cannot tell the two parties apart: `offer` binds whichever logged-in account calls it first for that `rid`, and the new device has no authenticated knowledge of who that is. Attack: an attacker with an account of their own who has seen the QR (`rid`, `E_new_pub`; a photo, a screen share, a link forwarded as an image) calls `offer` first with an `E_old` they hold. Then (a) the real old device gets `409 bad_state`, (b) the attacker derives `ss` and `K_ans` and reads the new device's answer, (c) the attacker can COMMIT: a link signed by the attacker's OWN identity key for the attacker's own account is a valid link, so the new device ends up logged in as the ATTACKER'S account (and would accept a package of the attacker's making). Nothing in the wire protocol prevents this; the defence is a short authentication string that only the genuine pair can share. Clients MUST implement all of:
1. SAS = `HKDF(ss, salt = rid, info = "move-sas-v1")`, first 4 bytes read as u32 big-endian, `mod 10^6`, shown as 6 digits (zero-padded) on BOTH devices as soon as each has `ss`.
2. The OLD device calls `commit` only after the user taps that the codes match.
3. The NEW device logs in with its new keys, fetches (`GET .../package`) and applies the package ONLY after the user confirms that the codes match ON THE NEW DEVICE too, and it shows the account name and identity fingerprint it is about to become. On cancel it deletes the `rid` (`DELETE /api/move/{rid}`) and wipes the new keys.
With an attacker's offer the shared secrets differ, so the two codes differ (an attacker has one guess per session, 1 in 10^6) and the real old device never reaches its comparison. The same rules also close the server-substitution case in SECURITY.md.

### 16.2 The state package and test vectors (client format; the server only stores the sealed bytes)
`package = iv(12) || AES-256-GCM(K_pkg, iv, aad = "move-pkg-v1" || rid, container)`, at most 8 MiB. The old device keeps the container below 7 MiB. `container` is `0x00 || json` (UTF-8) or `0x01 || deflate-raw(json)` (only when `CompressionStream` exists and saves at least 10 percent). The reader inflates with a hard cap of 32 MiB. `json` is `{"v":1, ...}`; every binary field is unpadded base64url. The NEW device treats the package as UNTRUSTED input: every field below is checked and unknown fields are dropped (the state is rebuilt field by field); any violation refuses the WHOLE package (the account still works, without state).
```
v 1, ts, oldIk(65, a valid P-256 point), link(123), linkSig(64)         the link names this account, this device id and this IK_new; it must verify under oldIk ("cont-v1" || link)
profile?  {name 1..200, avatar? (JPEG, <= 24000 chars)}                  no rev / avatarRev: the new device re-announces the profile (rev and avatarRev restart at 2)
prefs     {lang, theme, calls.direct, calls.loud}  values [a-z0-9.-]{1,16}   a whitelist; nothing else travels
contacts  <= 5000 {userId, deviceId (lower-case uuids), identityPub (65, valid point), trust, firstSeenAt, name? (<= 200), avatar?, profileTs?, linkTs?,
                   app? (the announced app tag, 1..32 of [A-Za-z0-9._+-]), appBuild? (same charset), appAt? (int; only with app; added 2026-12-17, no version bump: an older new device ignores them, an older package has none; ADR-011),
                   prior? {deviceId, identityPub, until}, moved? {kind move|recovery, at, noticed?, wasVerified?}, pendingChange? {identityPub, deviceId, detectedAt}}
          trust is carried EXACTLY (verified | vouched | unverified | awaiting | rejected): the comparison code was confirmed on both phones by construction; any other value refuses the package
chats     <= 5000, ACTIVE chats only {chatId, kind direct|group, name? (<= 200), role, createdAt, joinedSeq, serverLastSeq, cursor, readSeq, lastActivityTs, trustedUsers (<= 100 uuids)}
          unread is set to 0; the cursor continues from the old device (the server delivers per chat after it)
members   <= 100 per chat {chatId (a chat of the package), userId, deviceId, identityPub, role, joinedSeq, deliveredSeq, readSeq, left, joinProof? (<= 256 B), invitedBy?}
archived  chat ids of the package;  vouches  [["<chatId>:<userId>:<by>", {fp, by}]] <= 5000 (early vouches)
chains    <= 20000, at most 3 per (chat, sender) {chatId, dev, skId, state}   state = installedAt(u64) || the receiver chain exactly as stored (46 + 44 * skipped bytes, skipped <= 2000)
```
The peers' RECEIVER chains move so messages sealed before the move still open; the old device trims each chain's skipped keys to the newest 2000, then 200, then 0 and drops photos first when the container would exceed 7 MiB (otherwise it refuses: `too-large`). DOES NOT MOVE: messages, the search index, the outbox, drafts, OWN sender chains, signed-prekey privates, high-water marks, the media cache, the push subscription, the app lock. After the import the new device creates its own sender chain in every chat (its device id is new) and distributes it through the normal `distribute` path; peers rotate theirs after adopting the move link (section 14).

Own member rows are rewritten to name the new device; members without a contact record are dropped (the server's `chat_state` brings them back).

Vectors (independent implementation: Node `createECDH('prime256v1')`, `hkdfSync`, `aes-256-gcm`; the same numbers are asserted in `web-ui/src/crypto/move.test.ts`):
```
E_old private (u256)  0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20
E_new private (u256)  e0dfdedddcdbdad9d8d7d6d5d4d3d2d1d0cfcecdcccbcac9c8c7c6c5c4c3c2c1
E_old public          04515c3d6eb9e396b904d3feca7f54fdcd0cc1e997bf375dca515ad0a6c3b4035f4536be3a50f318fbf9a5475902a221502bef0d57e08c53b2cc0a56f17d9f9354
E_new public          041bbd2f7cd688a7fb8db0ec69aded0c329f5df628a6215f37ce65a64389d3e2b76b1574aca72e1bb3fe94c14f36a625c866ae535726baeb35ce669fbacb6debb0
rid                   a0a1a2a3a4a5a6a7a8a9aaabacadaeaf
ss                    9fffe6b2665bb77633d501195b343697785649ea2c925880c0a502b92bea7fa9
K_ans                 977c916ad0a526c4279f31a59035095e0ba8a94ced44366e732c59c009e2cb77
K_pkg                 4356c80dfecef2f8f1d91d594ec5a9d98172a5804549246f7d9aa10d8f8f7a89
sas bytes / SAS       4580accc  ->  0x4580accc mod 10^6 = 060748  (shown "060 748")
QR                    https://chat.example/m#AaChoqOkpaanqKmqq6ytrq8EG70vfNaIp_uNsOxpre0MMp9d9iimIV83zmWmQ4nT4rdrFXSspy4bs_6UwU82piXIZq5TVya66zXOZp-6y23rsA
answer (iv 0102..0c, newDeviceId 10..1f, IK_new 04||11*64, keyId 1, spkPub 04||22*64, spkSig 33*64)  242 bytes:
  0102030405060708090a0b0c3891ba6195cbefa0f9b27d743433d07d43618cc5d17f55adf40dd1af918f3ae0848321e865e500bcc96cea9230b52e52dcef0423e633cd9a6fa51636e6bbd606f50e7fa2ea861b1351f60cbed654b4758485d010515b8028c58ac3208677b19a44f30020cc0189f7c8d7dece1688e96841a617a9c39c64ac2db0f67cb644d89480e4a612ebaadd5ff9d1ff7ac85cd50ff1b76b3e948374a7246c38a0a852c3430bdb71aef7ddb6f70a56dbc63d5bf1350b982c4ca0ff577ddd6e54c96678721b7d192c19f0ed1a484b094b694ac45b4c3ed6e05b84bfe4ef73c992330986b407301ca8d991a6
package envelope of the 7 bytes {"v":1} (same iv)  0102030405060708090a0b0c913d6bd07a817fcaaf7326047d833d323c9a15aec4f32c
link (userId 40.., oldDeviceId 50.., newDeviceId 10.., IK_new as above, ts 1700000000000)   0101404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f101112131415161718191a1b1c1d1e1f04 || 11*64 || 0000018bcfe56800
```

### 16.3 What each client does on every failure (web)
OLD device, before the commit: any failure, a "codes differ" tap, closing the screen: `DELETE /api/move/{rid}` (only when it bound that rid itself: an offer refused with `409` never deletes anything), nothing was stopped, nothing is lost. At the commit the engine is stopped (the cut point), the package is built from memory plus the stored receiver chains, then `POST commit`. Refused (`4xx`/`5xx`), too large, `outbox` no longer empty: the engine restarts and the phone is intact. No reply at all: one login with this device's key; `401 device_retired` means the commit probably landed, but a server could forge that answer, so the phone does NOT erase itself: it reports `accountGone: 'moved'` and the app shows the "Account moved" screen with an erase button (the same screen as after a crash). Anything else keeps the phone and restarts the engine. Only a received commit reply ends in the automatic "Moved. This phone is being erased". If the app dies after the commit, the next start gets `401 device_retired` and shows the "Account moved" screen with the erase button.
NEW device: keys, the sealed move token and the ephemeral private key (non-extractable) are stored BEFORE the request is created, so a reload resumes the same QR; the tap on "the codes match" is stored BEFORE the answer is sent (a reload re-sends it). Cancel, "codes differ", expiry, a refused or unreadable rendezvous: `DELETE` with the move token, the unfinished keys and the stored state are removed. `committed` without a stored tap is never followed (no login, no package read). After the login the package is read once; it is held in memory until the user taps "Continue as <name>" (the name comes from the package; without a readable package the screen shows the key fingerprint only); declining after the login erases the device. A package that cannot be read still leaves a working account without state. The single package read retries `429`, `5xx` and network errors (up to 8 tries, about 30 s, about 1.8 s after a `429`; the server consumes the package only on a `200`); only a `404` means the package is gone. The calls after `committed` are spaced so they do not trip the per-rid poll limiter. After the login a marker `meta moveImport` says the package is not applied yet and, once read, holds the opened container sealed with the device's local key; a reload shows "Continue as <name>?" again from it (or the no-state step when it is missing), and accept or decline deletes it. A move never adopts or discards the keys of an unfinished restore (`restoreSent` / `restorePending`): it refuses with "Finish the restore first". Only one tab drives a move (Web Lock `move-in`); another tab that finds the device already registered offers no erase.
