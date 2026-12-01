# Reactions: design memo (2026-12-01, adviser; accepted by the orchestrator)

Requirement: one reaction per person per message; Telegram-like chips under the bubble; hover heart on desktop, picker on hover of the heart.
Server stays blind and UNCHANGED. A reaction is an ordinary sender-key message with a new plaintext body kind.

## 1. Body (PROTOCOL.md new section 5d)
`{"v":1,"t":"reaction","id":<lowercase uuid>,"from":<target author userId>,"e":<emoji>|"" ,"at":<int ms>}`
- `id` matches UUID_RE. `from`: same rule as `reply.from` (1..64 of `[A-Za-z0-9_.:-]`); KEEP it: the backend only enforces UNIQUE(sender_device_id, client_msg_id) (0005_messages.sql:10), so a hostile member can reuse another's clientMsgId in the same chat; `from` binds the reaction to the real author (same rule as 5a/5b).
- `e`: string, <= 16 UTF-16 units; `""` = remove. Receiver normalises `"❤"` to `"❤️"`, then matches exactly against allowlist `REACTIONS_KNOWN`: picker set ❤️ 👍 😁 🤣 😢 🔥 👀 (export `REACTIONS`, this order); reserved but accepted on receive: 👎 😮 😱 🙏 👏 🎉 🤔 💯 😍. A well-formed `e` not on the allowlist decodes as `""` (clears that user's slot on this client). No free text, bidi or long strings can ever be rendered.
- `at`: safe integer >= 0, sender-asserted, orders only the sender's OWN slot.
- Malformed => lenient `{t:'unknown'}` like `delete` (body.ts ~340). Extra keys never copied (no `__proto__`).
- Ordering: LWW per (reacting user, target) by `(at, seq)` lexicographic (NOT seq alone: the outbox can reorder retries / rate_limited items). Sender computes `at = max(now, ownSlot.at+1, newest own outbox reaction for the target .at+1)`. Removal stays as a slot with `e:""` so a delayed older reaction cannot bring it back.

## 2. Receive rules
Reaction `r` (state ok, any authenticated sender incl. own echoes) applies to target `t` in the SAME chat only if: `t.state==='ok' && !t.deleted`, `REACTABLE.has(t.kind)` (= DELETABLE: text/photo/file/voice), `t.senderUserId === body.from`, `t.seq !== r.seq`. Own messages may be reacted to. Slot key = `r.senderUserId`.
- Target missing or `pending-decrypt`: keep an intent `{id, from, userId, device, e, at, seq, ts}` in meta `rxintents:{chatId}`, one per (id,userId) with the highest (at,seq). When the target becomes ok (same batch, later batch, retryOnce) apply intents whose `from` matches, then drop all intents for that id.
- Target deleted (everyone or me): `tombstone()` (messages.ts:63-65) rebuilds the row without extra fields, so reactions vanish; later reactions ignored (`t.deleted`).
- In a batch: `applyDeletes` first, then `applyReactions`.

## 3. Storage
`MessageRecord.reactions?: {u:string; e:string; at:number; s:number}[]` (store/types.ts:90-108). Cap 256 slots per message (evict cleared slots first; then ignore new users). Sealed with the row, returns with every page load, vanishes with tombstone/chat delete/clear/retention purge. Search ignores it (`textOfBody` null for this kind). Reaction rows themselves stay as ordinary rows (needed for seq dedupe/cursor), hidden from views.
New `applyReactions(chat, recs)` next to `applyDeletes` at messages.ts ~747 (ingest) and ~921 (retryOnce), and in `onSent` ~444-451 (own echo is written there and deduped later). Targets in the batch mutated in place; stored targets come back as `put` ops. archive.ts ~179: also delete `rxintents:{chatId}`.

## 4. Unread / preview / notifications
`weight()` (messages.ts:67) and PREVIEWABLE (body.ts:140) already give `reaction` weight 0 / no preview: do NOT add it to either. No local notification. Web push wake-up cannot be suppressed without a wire change (generic "m" push per stored msg, coalesced 1/min): ACCEPTED and documented (same as profile/delete). Edits needed because they switch on kind: `visibleDesc` messages.ts ~1175 skip `reaction`; `outboxViews` ~1338 and `findView` ~1357/1359 exclude `reaction`; `classify` ~1100 returns `not-found` for `reaction` like `delete`.

## 5. Engine API (CLIENT-ENGINE.md section 15)
```ts
setReaction(chatId: string, clientMsgId: string, emoji: string | null): Promise<ReactionOutcome>
type ReactionOutcome = 'queued' | 'unchanged' | 'not-found' | 'not-reactable' | 'not-sent';
// throws EngineError: NOT_FOUND (chat), BAD_ARGUMENT (emoji not in REACTIONS_KNOWN / bad id), PASSIVE_TAB, NOT_REGISTERED, CHAT_CLOSED, KEY_CHANGE_BLOCKED (via enqueue)
export const REACTIONS: readonly string[];   // picker order (7)
MessageView.reactions?: { emoji: string; userIds: string[]; mine: boolean }[]   // count desc, then earliest `at`
MessageView.myReaction?: { emoji: string; pending: boolean }
EngineEvents.reactions: { chatId: string; clientMsgIds: string[] }              // target ids whose reactions changed
```
`not-sent`: target still in outbox. `not-reactable`: tombstone/system/unreadable row. `unchanged`: effective own reaction already equals `emoji` (nothing sent). Wired in engine.ts next to `deleteMessagesForEveryone` (~1031); re-exported from engine/index.ts.

## 6. Pending state
`view()` (messages.ts ~1314) overlays my newest outbox reaction for the target (highest ordinal) on top of stored slots, `myReaction.pending=true`. `setReaction` emits `reactions` after `enqueue`; `onSent` emits it after applying. In `onError` non-retryable branch (~480-507) a reaction body is DELETED from the outbox (no UI to retry), emit `reactions` + `error{code:'REACTION_FAILED'}`, display reverts. Rapid toggling = one message per toggle; newest `at` wins everywhere.

## 7. Bounds
One slot per (user,target), <= 256 slots/message. Intents: 100 per device, 2000 per chat, 120 days; same constants and eviction loop as delete (messages.ts:44-46, 1070-1083; factor into a shared helper). Existing pacer + server rate limit apply. A hostile member can only change their own slot.

## 8. Mixed versions
Old builds decode `reaction` as `unknown` (state ok, weight 0, no preview) but render an "Unsupported message" bubble (`visibleDesc` only filters `delete`; grouping HIDDEN lacks `unknown`). DECISION (orchestrator): ship in one release, accept the transient bubble on stale old tabs; do NOT hide ok/unknown rows in the new build (it would hide future kinds).

## Tests (each must fail without the fix)
Body decode (valid; `❤` normalised; off-allowlist or bidi => `e:""`; `e` > 16 units, bad id/from/at, `__proto__` => unknown). No side effects (unread, lastPreview, lastActivityTs unchanged; archived chat not revived). Ordering/LWW out of order; removal not resurrected by older late reaction. Intents (same batch, later batch, pending-decrypt target decrypts later; wrong `from` ignored and intent spent). Delete everyone/me clears reactions and later ones ignored; non-reactable targets ignored. Rapid toggle ❤ → 👍 → null → 🔥 with `rate_limited` on the 2nd => 🔥 on both clients (fails under seq-only). Permanent failure: outbox row dropped, view reverts, error emitted. Bounds (100/2000/120d/256). Views (`loadLatest` fills 50 visible rows despite 200 reaction rows; outboxViews/findView exclude; chat delete removes `rxintents`). Store conformance: `reactions` round-trips in idb and memory. Integration: 3-member group, A reacts/changes/removes, B and C converge.

## UI notes (for the UI step)
Bubble chips (emoji + up to 3 small avatars + count); `sameMessage` (Bubble.tsx) must compare a reactions signature, because `mergeLatest` (MessageList.tsx:25) reuses the old object when it returns true; hover heart (fade in smoothly), hover on heart opens picker, click on heart toggles ❤️; reaction row in the tap/right-click menu; on the `reactions` event re-fetch ids held outside the latest window via `findMessage`; VirtualList must re-measure when a bubble's height changes (chips add height).
