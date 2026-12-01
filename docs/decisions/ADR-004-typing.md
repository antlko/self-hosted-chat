# ADR-004: "typing..." in direct chats

Status: accepted (2026-12-01). Supersedes the v1 decision "no typing indicators" (ARCHITECTURE.md: "Metadata minimisation" and "Also decided"; ADR-003: "Typing indicators stay out"; SECURITY.md).

## Context
Presence (ADR-003) already tells a direct-chat peer when you are online. The product owner asked for the missing half of a Telegram-like experience: seeing that the other person is writing a message right now.

## Decision
* **Who.** Exactly the presence pair rule (ADR-003): both users are active members of the same DIRECT chat, both accounts are enabled, and BOTH have `show_presence = true`. Never group members, strangers or admins. There is no separate setting: "Show when I was online" in Settings also controls "typing...", and turning it off stops both directions.
* **Wire.** Client -> server `{"t":"typing","chatId"}`; server -> peer `{"t":"typing","chatId","userId"}` to the peer's live connections (`Hub.SendLive`: no Web Push, never stored, never queued for an offline peer). The check is `store.TypingPeer` (one SQL query). The sender gets no echo and no error: every failure (not a member, a group, a hidden side, a bad id) is dropped silently, so the frame cannot be used to probe who shares a chat with whom or who hides.
* **Rate.** The client sends at most one frame per 3 s per chat while the user types (never for an empty field); the server drops frames faster than 1 per second per socket without a strike. The peer shows "typing..." for 6 s after the last frame; a message in that chat, a disconnect or turning presence off ends it at once.
* **Client.** In memory only (`engine/typing.ts`), never stored, cleared when the connection drops. Shown in the header subtitle of the direct chat instead of the presence text. Public facade: `Engine.notifyTyping(chatId)`, `Engine.isTyping(chatId)`, event `typing`.
* **Not sent:** the text, its length, or what is being typed. The frame carries no content.

## Alternatives considered
* A separate "typing" setting: one more switch for a half-feature; the reciprocal presence switch already says "I do not want to watch or be watched".
* Typing in groups: fan-out to up to 50 members and a larger metadata footprint; not now.
* Keep it out (the old decision): the owner decided against it.

## Consequences
* **What the server learns:** in memory, for the duration of the relay, that user A is typing in direct chat X at a given moment. Nothing is written, logged or stored.
* **What the peer learns:** that you have the chat open and are typing, and, by its absence, nothing else: people who hide presence are invisible to it too. A peer can see that you started typing and then did not send anything.
* Additive: a new frame type in each direction; old clients ignore an unknown server frame, an old server answers `unknown_frame` to a `typing` frame (the new client sends it only on a live connection and ignores the error).
