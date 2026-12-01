# Account, device and app-lock survey (2026-11-30)

Method: read-only survey by a researcher agent; facts tagged [established] were read in code or docs. Input to the design of device move, recovery and PIN.

## Accounts and devices
- [established] An account is exactly ONE device: `devices.user_id` is UNIQUE (`backend/internal/db/migrations/0002_accounts.sql:16-19`); `RegisterUser` inserts a user row and a device row (`store/accounts.go:89-92`); no endpoint attaches a second device (`api/api.go:113-125`); `docs/SECURITY.md:99`, `docs/ARCHITECTURE.md:80`.
- [established] No recovery table, no key backup, no email, password or handle. "Recovery: none. The keys exist only on the device" (`docs/SECURITY.md:94`). The earlier "Account recovery and deletion" commit = migration 0031 (`deleted_at`, `DELETE /api/me`) plus UI ("Forgot passphrase?" offering erase or delete).
- [established] Admin: list, disable/enable (`admin/admin.go`), registration mode, invites. Disable deletes sessions and push subscriptions. Deleted accounts cannot be re-enabled (409).
- [established] No SMTP or mail code anywhere in the backend; no third-party services (CLAUDE.md rule).

## Login and local state
- [established] Silent login: `POST /api/auth/challenge` (32 B nonce, 60 s, single use) then `POST /api/auth/login` verifies ECDSA over `"auth-v1" || Origin || nonce` (`api/handlers.go:142-200`). Cookie `sid`, 256-bit, HttpOnly/Secure/Strict, 90 days sliding.
- [established] Identity key, SPK keys and deviceKey are NON-EXTRACTABLE CryptoKeys in IndexedDB `chat` (`web-ui/src/session/session.ts:195-207`). LDK (32 random bytes) wraps all sealed local data (ADR-001): messages, outbox, chat names, drafts, settings, contact names and avatars, `secrets` (sender/receiver chains). Plaintext at rest: ids, seq, timestamps, membership, keys and trust fields. High-water marks in a separate DB `hw`; search index in `chat-search`.
- [established] "Выйти на этом устройстве" is a full erase (`app/erase.ts:200-209`): the identity key is gone, the same user_id can never log in again (no rebind endpoint). No client-side export/import exists; docs call an encrypted key backup "roadmap".

## App lock
- [established] PBKDF2-HMAC-SHA256, 600,000 iterations minimum (downgrade guard), 16-byte salt, AES-GCM wrap of the LDK (`crypto/ldk.ts`, `crypto/primitives.ts:51-53`). Any non-empty NFKC-normalised string. NO attempt counter, delay or lockout (`features/onboarding/Unlock.tsx:68-80`). Forgotten passphrase = data lost. No auto-lock timer (lock on cold start, Settings "Lock now"). Onboarding does not offer app lock although `docs/CLIENT-ENGINE.md:55` says so.
- [established] A PIN fits the same seam (`wrapLdk` accepts any string). The lock blob is copyable and has no server throttle: offline brute force is the limit (10^4 or 10^6 keyspace at 600k PBKDF2 per guess).

## QR
- [established] Generation: `qrcode-generator` (lazy, `ui/Qr.tsx`). Scanning: `jsqr` 1.4.0 (lazy, `features/onboarding/Scan.tsx`, `scanCore.ts`). Invites carry 48 bytes in the URL fragment `/j#<base64url>`, never sent to the server.
