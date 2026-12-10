# ADR-012: big temporary files and direct transfer (2026-12-10)

## Context
Owner request: files from 100 MB to 5 GB, 20 GB a day for such files, stored only 24 hours, everything smaller as before; plus a way to send a file straight to the other person (they press accept, the file streams, nothing is kept on the server, huge sizes, progress, no server overload).

## Decisions
1. **Big files stay in the existing media store** with a different lifetime: classified by size on the server, excluded from the per-user quota, a rolling 24 h ingress budget in its own ledger (no refund on cancel: an abuse guard), `expires_at` = completion + 24 h, tombstone + `410 expired` afterwards, disk-reserve check, three incomplete big uploads per user. Rejected: a second storage service (more moving parts), counting big files in the 2 GiB quota (one file would exceed it).
2. **The client streams big downloads to disk** (`SaveSink`: File System Access, else a service-worker stream, else a bounded Blob), because collecting 5 GB in memory is impossible on a phone. Rejected: a Blob only (crashes tabs), a server-side zip/range proxy (the server cannot decrypt).
3. **Direct transfer = WebRTC data channel, not a server relay.** The server would carry every byte (the owner asked it must not be overloaded) and the deployment is a Cloudflare Tunnel with a bandwidth ceiling; a data channel carries bytes between browsers and falls back to the TURN relay (Cloudflare/coturn, already configured for calls) only when no direct path exists. Rejected: relaying chunks over the websocket (server load, memory, head-of-line blocking for chat traffic), WebTransport (no peer-to-peer).
4. **Signalling reuses the call relay and `CallChannel`** (sealed, signed, replay-protected) with an `xf:` call id and a random key delivered inside an E2EE chat message of a new kind `xfer`. No server change: the relay is blind and never pushes. Rejected: new server frame types (needs a deploy of both sides for no gain).
5. **Integrity** is DTLS + exact size; no extra whole-file hash (hashing 5 GB in JS costs minutes). Rejected: per-chunk AEAD on top of DTLS (CPU for no new security: the signed SDP already authenticates the peer).

## Consequences
Both apps must be open for a direct transfer; no resume. A relayed transfer uses TURN quota. Old clients show the offer as unsupported. See docs/TRANSFER.md and docs/MEDIA.md for the details and the honest limits.
