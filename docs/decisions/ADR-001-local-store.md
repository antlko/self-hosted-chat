# ADR-001: client local store = IndexedDB behind a `LocalStore` interface

Status: accepted (S4a, 2026-11-27). Supersedes, for S4, the "SQLite-in-a-Worker" line in `ARCHITECTURE.md` sections 3, 4 and 6.
The SQLite/FTS decision is deferred to the search stage (S6).

## Context
The engine must persist chats, members, messages keyed `[chatId, seq]`, the outbox, per-chat sender/receiver chain state,
drafts and settings, with crash-safe ordering guarantees (PROTOCOL.md section 3: chain state must be persisted before the
message it protects leaves the device). SQLite-wasm + OPFS + sqlite3mc is a large, unverified dependency (ARCHITECTURE.md
marks it "V gate"); it is needed for 1M-message search, not for the messaging core.

## Decision
* The engine talks only to `LocalStore` (`web-ui/src/store/types.ts`). Two implementations ship:
  `openIdbStore(name)` (IndexedDB, browser) and `MemoryStore` (tests, headless). The same conformance suite
  (`store/conformance.test-util.ts`) runs against both (the IndexedDB one via `fake-indexeddb`).
* **One write primitive: `apply(ops[])`**, an atomic multi-table put/delete list (one IndexedDB transaction). All async
  crypto happens before `apply`, so no transaction ever waits on a non-IDB promise (which would auto-commit it early).
  Consequences relied on by the engine:
  * outbox item + advanced sender chain state commit together, before the frame is sent;
  * a received batch (messages + advanced receiver chains + cursor) commits together, and only then is it acked.
* Reads of whole pages decrypt each record (measured: 50 messages ~1 ms, 20k-message ingest ~5.4 s incl. verification).
* **Intentionally plaintext at rest:** the `members` table (userId, deviceId, identityPub, role, invitedBy, joinProof, joinedSeq, delivered/read cursors, chatId), the `chats`/`messages` metadata (chatId, seq, ts, kind, state, sender ids, clientMsgId, cursors, unread, `trustedUsers`) and the `contacts` key/trust fields. These are structural, mostly also known to the server, and needed for queries and ordering without decrypting; only content (bodies, names, previews, drafts, profile) is sealed. Anyone with the database can therefore see who talks to whom, when, and how much.
* Tables: `meta`, `settings`, `chats`, `members`, `contacts`, `messages [chatId,seq]` (+ index `[chatId,clientMsgId]`),
  `pending [chatId,seq]` (undecryptable-yet index), `outbox` (+ index `ordinal`), `secrets`, `drafts`.
* **Encrypted with the LDK (AES-256-GCM, AAD = record label):** everything in `secrets` (sender chain state, receiver chain
  state incl. skipped message keys, invite secrets).
* **Field-level encryption at the store boundary (review round, supersedes the earlier "bodies are plaintext" decision):** the
  engine talks to a `SealedStore` wrapper (`store/sealed.ts`). `messages.body`, `outbox.body`, `chats.name` + `chats.lastPreview.text`,
  `drafts.text`, every `settings` value (profile) and `contacts.name` are sealed per record with AES-256-GCM under a per-table
  HKDF subkey of the LDK, AAD = table + primary key (blobs cannot be swapped between records). Ids, `seq`, timestamps, `kind`, state
  and cursors stay readable metadata. Tests scan the raw in-memory and IndexedDB contents for plaintext markers and find none.
  Consequence: the search stage (S6) must index from the engine's `stored` events/decrypted reads, never from the raw store. The LDK itself is stored wrapped by a non-extractable device key
  (defence in depth) or, with app-lock, only by the PBKDF2 passphrase blob (`crypto/ldk`).
* IK/SPK private keys and the device key are non-extractable `CryptoKey`s stored by structured clone in `meta.device`.
* Pagination: `queryMessages(chatId, {afterSeq?, beforeSeq?, limit, order})` over the primary key range (no scan).
* Search hook: `onMessagesStored(batch)` / `stored` event after every commit of decrypted messages. Nothing is indexed yet.

## Consequences
* (+) No wasm, no Worker needed for correctness; works in every target browser (Safari 16.4+ included); tiny bundle impact.
* (+) Atomicity is a property of the interface, so a later SQLite store can implement it with one transaction.
* (-) Protection depends on the LDK: without app-lock the LDK is wrapped by a non-extractable device key stored in the same
  origin storage, which only stops casual reads. Offer app-lock during onboarding (`onboard({appLock})`, `engine.setAppLock`).
  Metadata (who/when/how long, seq numbers, member ids) is not encrypted.
* (-) No server-side-like queries: unread counts, previews and "contiguous cursor" are maintained incrementally by the engine.
* (-) IndexedDB can be evicted; the engine calls `navigator.storage.persist()` (guarded) after onboarding. Loss = lost account
  and history in v1 (one device per account), as already accepted in ARCHITECTURE.md section 9.
* Worker: the decrypt/verify step is already isolated behind `DecryptBackend` (plain structured-cloneable job/result).
  Moving the store into a Worker means exposing `LocalStore` over `postMessage` (all methods are async and return copies).
