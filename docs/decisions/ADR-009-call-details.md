# ADR-009: Call details (a per-call card, device-local)

Status: accepted for implementation 2026-12-09 on the owner's request: "on a call, afterwards, one can check the call's metadata: average ping, what the call went through, whether it was encrypted, and also DURING the call, like a click on the message-info. User-friendly and only for those who need it."

## Decision
1. A dialog card "Call details". Top: lock line (End-to-end encrypted / honest warning), path in words, "Ping N ms" with a quality word, duration. Below, a closed-by-default "Technical details" disclosure (protocol, candidate TYPES, fallback outcome, ping min/avg/max, jitter, loss, codecs, bitrates, video size, DTLS/SRTP names, pin check, restarts, timings, end reason).
2. Entry points: an "i" button on the call screen (live card), and the call entry in the chat history (button; same look). No new tabs or menu items.
3. Data: the call manager (lazy calls chunk) feeds `getStats()` every 2 s into running aggregates (no per-sample arrays) and writes ONE summary per call at the end into its own IndexedDB `callinfo`, sealed with `engine.sealForFeature('callinfo', 'c:<chat>:<call>')`, keyed by (chatId, callId). Caps: 200 per chat, 1000 total, oldest first. Removed on `chatDeleted`, sign-out/erase (`onWipe`, `KNOWN_DBS`); lock discards reads in flight. Written only for calls that connected or were accepted and then failed; declined, missed and unanswered calls store nothing.
4. The summary type holds only numbers and enumerated words; the reader re-validates every field. Never IPs, ports, candidate strings, SDP, fingerprints, names, user ids or the call id.
5. "Encrypted between your devices" is derived: connection state `connected` (DTLS complete) and the signed-SDP fingerprint pinned. It does NOT check who the other person is (key trust or key changes): the card says so and shows a separate line "Contact verified / not verified" for direct chats, read from the public chat list. Never connected: no claim.

## Why local-only
Everything in the card is measured on this device. Sending it (even to the peer) would add metadata for no benefit; each phone keeps its own view. The server stays blind. A peer or operator never learns that someone looked at a card.

## Retention and limits
Rows live until the chat is deleted, the device is erased/signed out, or the per-chat/total cap evicts them. They are sealed, so while the app is locked nothing is readable. Another device or an old call has no summary: the card says so. Browser support for fields varies (Firefox/Safari expose fewer); missing values are not shown. The verification line comes from the chat list, not from a fresh check.

## Alternatives rejected
- Extending the in-memory recorder (5 calls, lost on reload): it is a troubleshooting log, not a history.
- Storing the raw stats or a sample series: bigger, more sensitive (addresses appear in stats), no user need.
- Sending a summary to the peer: new protocol surface and metadata, no gain.
