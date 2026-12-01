# ADR-003: presence ("online" / "last seen") for direct-chat peers

Status: accepted (2026-11-29). Supersedes, for online / last-seen ONLY, the v1 decisions "no typing/online indicators" and "day-granularity last_seen" (ARCHITECTURE.md: "Metadata minimisation" and "Also decided"). Typing indicators were added later: ADR-004.

## Context
The users (many of them elderly) ask "is she online, did she see my message?". Telegram-style "last seen" answers that. The product owner chose: exact (minute precision), shown by default, with an opt-out. The cost is new metadata on a server that is otherwise blind to behaviour.

## Decision
* **Who sees whom.** Viewer V may see subject S only if V and S share an ACTIVE DIRECT (one-to-one) chat (both are active members, neither left or was removed), both accounts are enabled, and BOTH have `show_presence = true`. Never group members, strangers or admins. The rule lives in two SQL queries (`store/presence.go`); the REST and WebSocket paths both use them, so the UI is never the enforcement point.
* **Reciprocal opt-out.** `users.show_presence boolean not null default true`, changed with `PUT /api/me/presence {"show":bool}`. A user who hides is invisible AND receives nothing about others (`GET /api/presence` returns `{"peers":[]}`, no `presence` frames): hiding cannot be used to watch others.
* **What is stored.** `devices.last_seen_at timestamptz` (migration `0032_presence.sql`), truncated to the minute: written when a WebSocket closes and at most once per 60 s per device while connected (in-memory throttle, no write per frame). `devices.last_seen_day` (admin screen) is unchanged. "Online" is not stored: it is "the hub holds at least one live connection" (memory only).
* **Delivery.** `GET /api/presence` for the initial state (every connect) and a WS push frame `presence {userId, online, lastSeenAt|null}` to each ONLINE direct-chat peer who may see it, when the user's first connection opens, when the last one has been closed for 5 s (a quick reconnect cancels it, so a flapping client does not spam), and when the setting is toggled (hide -> `online:false,lastSeenAt:null`). Frames about one user are coalesced to at most one burst per 3 s. Fan-out is bounded to the user's direct-chat peers (cap 1000), never a broadcast, and never triggers Web Push. Nothing is logged.
* **Client.** In-memory only (never persisted). Cleared when the connection drops (nothing stale-looking is ever shown), reloaded on connect, text recomputed every 60 s and on visibility change. Shown only in the header of a direct chat; with no data (peer hides, never connected) nothing is shown: there is no "last seen recently" fallback.

## Alternatives considered
* Keep "no presence" (privacy-pure, but the owner decided against it).
* Coarse buckets ("recently", "within a week") like Telegram's default: hides exact times from contacts, but the server would still hold exact times, and the owner asked for exact.
* Opt-in (default off): safer, but then nobody sees anything and the feature is useless for the people it is for.
* One-sided opt-out (hide yourself, keep watching): lets people watch without being watched; the reciprocal rule is simpler to explain ("If you turn this off, you will not see when others were online either").
* Per-contact visibility: more control, much more UI; not now.

## Consequences
* **What the server now learns** (beyond SECURITY.md before): the time, to the minute, of each account's last connection activity, persisted; and, in memory, which accounts are online right now (it always knew this; it is now also sent to peers). The server and its operator can read `last_seen_at` for every account regardless of `show_presence` (the setting limits what OTHER USERS get, not what the database holds). Anyone who can read the database learns when each account was last active.
* **What contacts learn.** A direct-chat peer who has presence on sees when you are online and when you were last online, to the minute, including whether you ignore their messages while online. Join and leave of a connection is visible within about 5 s. Turning it off removes this (and hides theirs from you).
* The 5 s offline debounce, the 3 s coalescing and the 60 s write throttle bound traffic and DB writes; they do not hide anything.
* Group chats show no presence at all.
* Schema change is additive (two columns); a downgrade just ignores them.
