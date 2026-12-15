# Search (S6)

All search runs on the device; the server is blind. Code: `web-ui/src/search/**` (index, worker, tokenizer, ranking), `web-ui/src/features/search/**` (UI). Decision record: `decisions/ADR-002-search.md`.

## Design in one paragraph
An encrypted LSM inverted index in a dedicated Worker. A **memtable** (RAM, bounded) is flushed as an immutable **segment**: terms sorted, front-coded, grouped into ~32 KB **chunks**, each chunk sealed with AES-256-GCM (AAD = `segment|chunk`). Only the first term of each chunk is kept in RAM (inside a sealed manifest on disk). Segments are merged size-tiered (4 -> 1), time-sliced: the merge yields to the event loop every ~8 ms of CPU. Postings = doc key (`chatNo*2^24+seq`) delta-varint + 1 info byte (tf, length bucket). Exact, prefix (contiguous term range) and typo lookups are range scans over sorted chunks; no plaintext and no token hash is ever stored. The index holds no message text: snippets, phrase checks and highlights decrypt the single message through the engine.

## Key handling, lock, wipe
* 32 random bytes (index master) are sealed with the account key (`engine.sealForFeature('search','master',...)`, LDK-derived) and stored in the `chat-search` IndexedDB. The worker gets a non-extractable HKDF-derived AES `CryptoKey` (structured clone). Index key unavailable = index unreadable.
* Locked (`boot==='locked'`) or tab passive: `service.lock()` flushes, closes the worker (key and caches vanish). Unlock re-opens.
* A hook registered with `engine.onWipe()` (whatever the tab role) makes `engine.logoutAndWipe()` first delete the `chat-search` database and waits until the delete is confirmed (blocked deletes are retried; if it never completes the data is still **unreadable because its key is destroyed**: the master blob is sealed under the account key that the wipe removes). A stale index (sealed under another account key), a damaged or truncated state blob, or a state with a lower generation than the last one seen is discarded (chunks + state only; the master blob is kept) and rebuilt automatically. Verified by unit tests (`installWipe`, `deleteIdbIndex`); the logout path is also covered end to end by `web-ui/e2e/erase.spec.ts` (Settings, *Erase this device*).
* Multi-tab: every open, flush and merge runs inside the Web Lock `search-index:<userId>`; orphan chunks are only deleted under it. The sealed state carries a generation counter; a writer whose generation is behind the stored one gets `STALE` and writes nothing (the service reopens from disk). The last generation seen is also kept in localStorage: a lower one on disk (restored backup) = reset.
* Worker URL goes through a Trusted Types policy (CSP has `require-trusted-types-for 'script'`).

## Query semantics
Folding: lower case, NFKD minus marks, ё->е, **й->и (so мой and мои match each other: recall over precision, decided)**, Ukrainian і ї є ґ mapped to what a Russian keyboard types (і->и, є->е, ґ->г), ß->ss, apostrophes dropped. Words = letters/digits; each emoji is a token; CJK/kana/hangul: unigrams + overlapping bigrams. Multi-word = AND; the word being typed (last, >=2 chars, no trailing space) is a prefix; `"quoted"` = AND of exact terms then adjacency verified on the plaintext; typo tolerance (edit distance 1 incl. transposition) for words >=5 letters without digits, applied only when fewer than 8 hits, first 2 letters must be right. Ranking = BM25 (k1 1.2, b .75; tf and length from the info byte) x (1 + 0.8*exp(-age/45 d)); prefix 0.85, typo 0.6. Recency uses per-chat sampled (seq, ts) pairs (one per 128 seqs + a moving tail sample), so the state is O(docs/128).

## Memory and pacing
Budget `maxHeapBytes` = 60 MB (accounted, enforced): memtable <= 25 % (auto flush), chunk LRU <= 40 %, query buffers <= 25 % (a query that would exceed it is truncated and flagged). Backfill (`service.ts`): newest page of every chat first, then older pages round-robin, 100 messages per step, `requestIdleCallback` (30 ms timer on Safari) between steps; durable every 5000 docs; **resumable** because the index persists the seen-seq ranges per chat and the driver jumps over covered ranges. Progress (calm text in the results panel only) = 1 - remaining/total seqs.

## Measurements (synthetic corpus: 1,000,000 messages, 200 chats, en/ru/uk, Zipf, ~6 words, emoji/numbers/typos/names; `node scripts/bench-search.mjs`)
Headless Chromium 1x and 4x CPU throttle (proxy for a low-end phone), real IndexedDB + WebCrypto, index code on the main thread; macOS arm64 dev machine. Final run after the review fixes.

| | desktop 1x | 4x throttle |
|---|---|---|
| index build (core only) | 16.1 s = 62k msg/s (+2.5 s final compaction) | 65 s = 15k msg/s (+9.5 s compaction) |
| query p50 / p95 / p99 (300 mixed queries, cold chunk cache) | 1.4 / 11.9 / 26.8 ms | 5.5 / 45.6 / 104 ms |
| worst (most frequent word exact, 2-char prefix) max | 38 ms | 165 ms |
| in-chat p95 | 5.3 ms | 32.5 ms |
| **queries while a full compaction runs** p50 / p95 / max | 3.4 / 20.5 / 46 ms | 16.5 / **77.5** / 185 ms |
| index on disk | 21.9 MB (22.9 B/msg), 410k terms, 5.5M postings | same |
| retained JS heap (after forced GC) over baseline | 13 MB | 13 MB |

**Real backfill path** (`--alt backfill`: SearchService + inline client + real IndexedDB, 250,000 messages, 200 chats, newest-first round-robin pages of 100, `flushEveryDocs=5000`, fake zero-cost text source so decrypt cost of the engine is NOT included):

| | 1x | 4x |
|---|---|---|
| wall | 19.5 s = 12.8k msg/s | 36.0 s = 6.9k msg/s |
| IDB transactions / state writes | 158 / 65 | 158 / 65 |
| state blob avg / max | 35 / 57 KB | same |
| chunk bytes written vs final index | 29.0 MB vs 8.0 MB = **x3.6** write amplification (x3.9 with state) | same |
| query latency while backfilling p50 / p95 / max | 14.5 / 44.5 / 54.5 ms | 35.7 / 102.6 / 115.9 ms |

Finding: the first version sampled a timestamp whenever the clock moved by 6 h, which made the sealed state O(docs) (362 KB per write at 50k messages, state bytes ~ chunk bytes). Fixed by sampling one (seq, ts) per 128 seqs + a tail sample; state is now 35 KB at 250k. With 5000-doc flushes the cost is acceptable (x3.9 total write amplification, 65 state rewrites for 250k messages), so the cadence stays and the state is not delta-coded. A real device adds the engine's per-message decrypt (~0.05 ms desktop, 4x on a phone) on top; 1M messages on a phone therefore backfills in minutes, not seconds, and is resumable.

Targets (<300 ms desktop, <1.5 s phone) are met with a wide margin, including during compaction and backfill. Caveats: synthetic text; raw (uncollected) heap peaks at ~150-200 MB during build because tokenization garbage is young-generation; real phones add slower IndexedDB; snippet cost (one engine decrypt per visible row) is not in the query numbers. Re-run: `node scripts/bench-search.mjs --n 1000000 --mode chromium --throttle 4` and `--alt backfill --n 250000`.

Spike alternatives (same corpus, Chromium 1x): (a) official FTS5 (sqlite-wasm 3.54, in-memory, prefix 2 3 4): 1M build 20.6 s, 167 MB (contains plaintext content), p95 34 ms, max 520 ms; plaintext on OPFS -> excluded; the only encrypted route is a third-party sqlite3mc wasm build (`@aztec-labs/sqlite3mc-wasm`, young, not vetted) -> not adopted. (b0) HMAC-keyed records + prefix buckets: 50k msgs: prefixes 2..6 = 2.4k msg/s, 171 B/msg (>= 170 MB at 1M, ~7 min build); prefixes 2..3 = 5.3k msg/s, 77 B/msg; 177k records for 50k msgs. (c) in-memory index: 100k msgs = 16 MB heap (-> ~170 MB at 1M, over the cap), 3 MB sealed snapshot, linear prefix scan 10 ms; fine only for a recent window.

## Leakage (disk attacker, unlocked-free)
Sees: that a search index exists, number of segments and chunks, sealed chunk sizes (~ total postings per term range), blob count; metadata already visible in the message store (chatId, seq, ts). Does NOT see: terms, term hashes, prefixes, per-term posting sizes (several terms share one chunk), message text. The sealed state/manifest holds chunk boundary terms and seen ranges; sealed too. Memory (unlocked) contains plaintext terms in the memtable and decrypted chunks. Not hidden: total corpus size class. Offline guessing of term frequencies is impossible without the key (AES-GCM, random nonces).

## Correctness rules
Messages the engine could not decrypt yet are not marked as seen: they are remembered, retried every 30 s and cleared by `stored` events. Chats the user left or was removed from are not indexed and their hits are hidden (postings stay until the index is rebuilt or wiped). When the browser refuses writes (quota) the backfill stops and the results panel shows one calm line; what is indexed stays searchable. Non-text messages in the in-chat view use the normal bubble (kind registry / calm "not supported" placeholder).

## Known gaps
Tokenizer limits (`search/tokenizer.ts`, index format unchanged): a token is cut at `MAX_TOKEN_LEN` = 40 characters, and only the first `MAX_TOKENS_PER_DOC` = 600 tokens of one message are indexed; the rest of a very long message (about the first 3-4 thousand characters of prose) is silently not searchable. The message itself is stored and shown in full.
No logout button exists yet (wipe path is unit-tested). No window/age option (not needed at measured sizes). Messages are never deleted/edited today; `remove`/`update` exist and are tested. Passive tabs do not search. Highlights inside bubbles exist only in the in-chat view (own bubble markup for text; other kinds use `Bubble`). Phrase search verifies the best 400 candidates globally (exhaustive in-chat, up to 5000). Search uses `engine.internals` to seal the master key: requested a public API.
