# ADR-005: Message reactions

Status: accepted (2026-12-01). Design memo: `docs/research/2026-12-01-reactions-design.md`.

## Context
Product requirement: Telegram-like emoji reactions, ONE reaction per person per message, chips under the bubble. The server is blind and must not change.

## Decision
* **Wire.** A reaction is an ordinary sender-key message with a new plaintext body kind `reaction` (PROTOCOL.md 5d): `{id, from, e, at}`. No backend, schema or crypto change.
* **Why `from`.** The backend only enforces `UNIQUE(sender_device_id, client_msg_id)`, so a member could reuse another member's clientMsgId in the same chat. `from` binds the reaction to the target's real author, the same authorization family as `delete` (5a).
* **Ordering.** Last writer wins per (reacting user, target) by `(at, seq)`, not by seq alone: the outbox can re-send an older toggle after a newer one (rate limit, lost ack). `at` is the sender's clock raised above its own previous value; it orders only the sender's own slot, so a lying clock affects nobody else. A removal is a slot with `e:""`.
* **Allowlist.** The receiver accepts only a fixed emoji list (picker set plus reserved ones); everything else decodes as "no reaction". No free text, bidi or oversized strings are ever rendered.
* **Storage.** Slots on the target's local row (`MessageRecord.reactions`, max 256), sealed at rest together with the body (payload `{__rx, body}`; old rows keep the bare-body payload). Tombstoning drops them. Reaction rows stay as hidden ordinary rows (seq dedupe, cursor). Unknown targets keep bounded intents (same bounds as delete, shared helper) in `meta rxintents:<chat>`; `SealedStore` seals that meta value too (other meta keys stay readable).
* **No side effects.** Weight 0 / not previewable: no unread, preview, activity, archive revival or local notification.
* **API.** `Engine.setReaction(chatId, clientMsgId, emoji | null)`, `REACTIONS`, `MessageView.reactions` / `myReaction`, event `reactions` (CLIENT-ENGINE.md section 15).
* **Mixed versions.** One release; stale old tabs show a transient "Unsupported message" bubble for the reaction rows. The new build does NOT hide every ok/unknown row (it would hide future kinds).

## Alternatives considered
* A new server frame or table (a reaction counter): the server would learn who reacts to what and would need a migration; rejected (blind server).
* Ordering by seq only: wrong under outbox retries (a stale toggle wins). Ordering by `at` only: a tie or a forged huge `at` would pin the slot; `(at, seq)` plus per-user slots limits the damage to the liar.
* A reaction as a field on a message edit: there is no edit mechanism.
* Keeping reactions in a separate table: needs a store migration; the row-embedded form comes back with every page load and dies with the message.

## Consequences
* Everyone in the chat sees who reacted with what. Push wake-up per reaction cannot be suppressed without a wire change (accepted, SECURITY.md).
* Each toggle is one small message (rate limit and pacer apply); rapid toggling sends one message per toggle.
* A reaction from a hostile member can only change their own slot; slots per message are capped at 256.
