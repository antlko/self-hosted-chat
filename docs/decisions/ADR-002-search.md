# ADR-002: search = encrypted LSM inverted index in a Worker

Status: accepted (S6, 2026-11-27). Supersedes the "SQLite FTS5 + sqlite3mc" line of ARCHITECTURE.md section 4 and closes the open point of ADR-001.

## Context
1M messages must be searchable on weak phones (<= 60 MB heap, never janky, p95 < 300 ms desktop / 1.5 s phone), prefix-as-you-type, typo tolerant, mixed en/ru/uk. A confiscated phone must reveal neither text nor tokens.

## Options measured (see docs/SEARCH.md for numbers)
* (a) FTS5 on OPFS: fastest to write, but the file is plaintext; no vetted encrypted VFS build exists (only a young third-party package). 167 MB at 1M. Excluded.
* (b0) one record per HMAC(term) and per HMAC(prefix len 2..6), sealed lists: 2.4k msg/s, 171 B/msg (170 MB, ~7 min at 1M), every flush rewrites thousands of records.
* (c) in-memory index: ~170 MB heap at 1M; only viable for a window.
* **(b) chosen**: sorted-run LSM, terms only inside sealed chunks. Core build 62k msg/s, 23 B/msg, query p95 12 ms (desktop) / 46 ms (4x throttle), 13 MB retained heap; real SearchService backfill of 250k messages 12.8k msg/s (1x) / 6.9k (4x), write amplification x3.9; queries during compaction p95 21 ms / 78 ms (4x).

## Decision
Custom index (b), core in `web-ui/src/search/core.ts`, run in a dedicated Worker, keyed by a random master sealed with the account key; deleted on logout (and unreadable anyway once the key is destroyed), closed on lock. Cross-tab: Web Lock `search-index:<user>` around open/flush/merge plus a generation counter in the sealed state (stale writer = no write; lower generation than seen = reset). Prefix and typo search are range scans, so no prefix buckets and no hashes are stored. Doc identity = (chat number, seq); the index never stores text. Backfill is resumable through persisted seen-seq ranges.

## Consequences
(+) small, fast, bounded memory, nothing readable at rest, no new dependency, no wasm. (-) typo tolerance needs the first two letters right; phrase checks decrypt candidate messages; ranges/recency use sampled timestamps; we own the format (versioned, `CHUNK_VERSION`, `State.v`). Leakage profile in SEARCH.md. Revisit if a vetted encrypted SQLite appears.
