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
Plaintext body (inside the sealed envelope above, no crypto change): `{"v":1,"t":"delete","ids":[clientMsgId,...]}`; 1..50 distinct lowercase UUID strings, anything else decodes as the lenient `unknown` kind. It is an ordinary sender-key message, so the envelope signature authenticates who sent it. **Receive rule (security-critical):** an id is applied only if the delete's authenticated sender (device AND user) equals the sender of the stored message with that `clientMsgId` IN THE SAME CHAT, and the target is a text/photo/file/voice message. Everything else is ignored silently. A delete that arrives before its target (or while the target is still undecryptable) is kept as an intent `(chatId, clientMsgId, deleter user/device, ts)` and checked against the target's real sender when the target is decrypted; intents are bounded (100 per deleter device, 2000 per chat, 120 days). The honoured effect is a tombstone: the row (chat, seq, clientMsgId, sender, ts) stays, body and envelope are erased, so a replay of the original is deduplicated by seq and cannot restore it. The server never sees any of this; it stays blind and unchanged.

### 5b. Optional body fields `reply` and `fwd` (text, photo, file, voice)
Plaintext body fields, inside the sealed envelope (no crypto change, the server stays blind and unchanged):
```
reply: { "id": clientMsgId (lowercase uuid), "from": userId (1..64 chars of [A-Za-z0-9_.:-]), "seq"?: integer 1..2^31-1 }
fwd:   { "name": string }     // snapshot of the ORIGINAL sender's display name, nothing else
```
* **Compatibility.** Both are optional extras on `{"v":1,"t":"text","text":...}` and on photo/file/voice bodies. An old client decodes the body, shows the text/attachment and ignores the extra keys, so nothing is lost (the quote and the "Forwarded from" header just do not show). A message without them is byte-identical to before.
* **Validation (receiver, `engine/body.ts`).** Strict type checks on the known keys only; unknown keys inside `reply`/`fwd` are never copied (no prototype pollution: a fresh object is built). **A malformed, wrongly typed or oversized `reply` or `fwd` is dropped; the message itself is always kept.** `fwd.name` is stripped of control, bidi and zero-width characters, whitespace is collapsed and trimmed, the result must be 1..64 code points (raw input over 256 UTF-16 units drops the field). The sender uses the same code (`normalizeExtras`) and gets `BAD_ARGUMENT` instead of a silent drop.
* **`reply` is resolve-only.** Nothing but the reference travels: the receiver looks `id` up in its own store, IN THE SAME CHAT (also in its outbox for own messages without a seq), and shows the quote only if the stored message is a readable text/photo/file/voice message whose sender userId equals `reply.from` (the same rule as 5a). Anything else shows the neutral "Original message unavailable". A message deleted for everyone resolves to its tombstone and shows "Message deleted": deleting the original therefore removes the quoted content for everybody, and no content snapshot of the original ever exists in another message. `seq` is only a hint (the UI re-resolves by id).
* **`fwd` is sender-asserted.** The forwarder writes the name; nobody can verify it (see SECURITY.md). It carries no userId, avatar, device or timestamp. A forwarded message that is forwarded again keeps the ORIGINAL `fwd.name`; an own message is forwarded with the forwarder's own display name. A forward never carries the `reply` of the original. Attachments are not shared between chats (blobs are bound to their chat): the forwarder downloads, decrypts and re-encrypts them with a NEW key and nonce prefix and uploads them to the target chat (a normal media send).
* **Vectors.** `PROTOCOL-vectors.json` covers the crypto envelope only, not body encodings; the decoding rules are covered by `engine/body.test.ts` (table tests: valid, wrong types, huge strings, `__proto__`, extra keys, old format unchanged) and `engine/reply.test.ts`.

### 5c. Body kind `profile`: name and photo
Plaintext body: `{"v":1,"t":"profile","name":string (<= 200 chars),"avatar"?:string}`. Sent by each user into every active chat on change, on chat creation and on joining. No crypto change, the server stays blind and unchanged (it only ever sees the sealed envelope).
* **`avatar` semantics.** Raw standard base64 (RFC 4648, padded, no whitespace) of ONE JPEG: never a `data:` URL, never a URL, never another type. **Absent = unchanged** (what old clients send, so they never erase a photo). **`""` (empty string) = the photo was removed.** Anything else is a photo that replaces the previous one. A current client always sends the field: the photo, or `""` when it has none.
* **Size.** The string is at most **24,000 characters** (hard cap; the sender makes a 128x128 JPEG, typically 3-12 KB, quality lowered until it fits). The whole body stays far below the 60,000 byte client body cap and the 64 KiB envelope cap. Because the profile is re-sent into EVERY active chat on change, the photo is deliberately tiny (N chats x its size); rapid changes are coalesced (only the latest stored profile is sent again).
* **Validation (receiver, `engine/body.ts::isValidAvatar`).** A string; characters only `A-Za-z0-9+/` plus up to two `=` at the end; length a multiple of 4 and <= 24,000; decodes to bytes that start with `FF D8 FF` and end with `FF D9`. A PNG, SVG-as-base64, a `data:` prefix, url-safe base64, truncated or oversized data fails. **A failing avatar is dropped while the profile message is kept**: the name still applies and the previous photo stays. Only after validation does the UI build `data:image/jpeg;base64,<string>` itself.
* **Whose photo.** The receiver stores it under the AUTHENTICATED sender (the user whose verified device signed the envelope), exactly like the name: there is no userId field in the body and none is read. A member cannot set another member's photo.
* **Storage.** Local only, in the sealed contact record (`contacts`, sealed together with the name); never fetched from the server. Server retention (30 days) therefore does not affect it. Forwards never carry an avatar (5b).
* **Compatibility.** Old clients decoded `avatar` as an unused string and ignored it: they keep working and show initials. New clients treat an old `profile` (no `avatar`) as "name only, photo unchanged".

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
Ephemeral `call` relay frames (see docs/CALLS.md): blob = `ver(2) || seq(u32 BE) || ct+tag || sig(64)`.
- `call-v2`: HKDF salt (`key = HKDF-SHA256(callKey, salt="call-v2", info=callId)`) and AAD prefix. AAD = `"call-v2" || len(callId)(1) || callId || len(senderDeviceId)(1) || senderDeviceId || dir(1) || seq(u32)`; dir 0 = caller to callee, 1 = reverse (implied by role, never sent).
- Nonce (12 B) = `SHA-256("call-nonce-v2" || senderDeviceId)[0..4] || seq(u32) || dir(1) || 0 0 0`.
- `call-sig-v2`: signature (ECDSA P-256 P1363, sender identity key) over `"call-sig-v2" || AAD || ct+tag`.
- `call-v1` / `call-sig-v1` (version byte 1, nonce without device id, never shipped to users) are retired: v1 blobs are rejected as unsupported.
- Receive rule: `seq` strictly increasing per direction; signature verified before decrypt; the peer key is the contact's pinned identity key and device.
