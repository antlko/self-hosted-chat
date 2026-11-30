# Security

Status: designed and reviewed internally by the project's own review process (every stage had an independent review, the crypto layer was
cross-checked against an independent Go implementation with shared test vectors). **No independent third-party audit has been done.**
If a person's safety depends on this software, read this whole page, run your own server and treat the limits below as real.

## 1. Who this is for, and the adversaries considered

The design assumes users in places where messengers are blocked or monitored, and an operator who may be pressured. Considered:

| Adversary | Goal | Outcome |
|---|---|---|
| Passive network observer (ISP, DPI) | read or classify traffic | Sees TLS to your domain: that this host is used, when, how much. No content. Cannot tell chat from calls except by volume and timing. |
| Active network attacker | modify traffic, impersonate | Needs a valid certificate for your domain. A mis-issued certificate would let it serve malicious JavaScript (section 3). It cannot decrypt past traffic. |
| Server operator or whoever seizes/compels the server | read messages, find out who talks | Gets ciphertext and the metadata of section 4. Cannot read content, names, titles or files. Can serve modified code (section 3). |
| Database/backup leak | same | Same as seizure: ciphertext and metadata. |
| Other users | impersonate, read others' chats | Every message is signed by the sender's identity key; chats are readable only by members who were sent the sender key; removed members lose access to new messages (the sender keys rotate). |
| Someone with the phone (seized, stolen) | read local data | Without the app lock: everything stored on the device is readable by whoever can use or image the browser profile. With the app lock: the data key is wrapped under your passphrase (PBKDF2-SHA256, 600,000 iterations): strength = your passphrase. |
| Malicious website / XSS | steal keys or messages | Strict CSP (the main defence), Trusted Types where the browser enforces them, no `eval`, no third-party scripts, private keys are non-extractable `CryptoKey`s (script can use but not export them). A successful XSS can still act as the user while the page is open. |
| Abuse (spam, scraping) | register, flood | Invite-only registration by default, rate limits, quotas. |

Out of scope: blocking of your domain or IP address (availability, not confidentiality), endpoint malware, a user who shows their screen,
global traffic correlation.

## 2. What is protected, what is not

Protected by end-to-end encryption (the server never has the keys):
- Message text, captions, display names and avatars (profile data travels as encrypted messages), chat titles, file names, the contents of photos, files and voice messages, call media and the call keys.
- Local search: the index is built on the device and encrypted at rest; the server takes no part.

Authenticated: every message and every key hand-over is signed with the sender's identity key. A server that injects, reorders-with-effect or alters a message is detected; it can only drop or delay messages. Keys are bound to contacts through the invite link (it carries a prefix of the inviter's key fingerprint), later changes block sending until the user accepts them, and safety numbers (digits or QR) let two people compare keys out of band.

Not protected:
- **Metadata** (section 4).
- **Availability.** The server (or the network) can refuse service.
- **Code integrity against a malicious server** (section 3).
- **Endpoints.** Anyone with your unlocked phone, or malware on it, sees what you see.
- **Screenshots, notifications on a locked screen** (the notification text is generic: "New message").
- **Post-compromise recovery inside a rotation window.** There is no Double Ratchet. If a sender key leaks, messages sent with that key chain from the leak point are exposed until it rotates (member removal, 7 days or 1000 messages). Per-message keys are deleted after use, so earlier messages stay safe (forward secrecy of the chain), unless the device was already compromised or the old key had been stored elsewhere.
- **Deniability.** Messages are signed, so a recipient can prove who wrote what to a third party who trusts the keys.

## 3. Trust model of a web app

A browser app runs code the server delivers. The unavoidable consequence: **a server that is malicious or under someone's control can serve JavaScript that exfiltrates keys or plaintext.** End-to-end encryption protects you from a server that only stores and relays; it does not protect you from a server that writes the client. This is the same limit as every web messenger.

What is done to reduce it (none of this removes it):
- Same-origin only: CSP `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; require-trusted-types-for 'script'`. No inline scripts, no `eval`, no third-party scripts, fonts, CDNs or analytics, so there is no third party that can alter or read the app. `require-trusted-types-for` is only enforced by browsers that implement Trusted Types (Chromium-based ones at the time of writing; Safari and Firefox are not guaranteed to): it is not enforced everywhere, and the strict CSP is the main defence.
- No `dangerouslySetInnerHTML` (lint-enforced), links are built as DOM text nodes; a hostile message cannot inject markup.
- Installed app updates are explicit: the service worker serves the cached app and a new version waits until the user taps *Update*. A server cannot silently swap the code of an already installed app; it can on first visit and for users who tap Update on a malicious build.
- The release workflow attaches an SBOM and build provenance to the GHCR image (see [RELEASE.md](RELEASE.md)); you can build the image yourself from source. We do not claim bit-for-bit reproducible builds.
- Safety numbers and the signed invite protect against a server that only swaps *keys*; they do not help against code that lies about what it shows.

What you can do: run the server yourself on a host you control; prefer the image you built or verified; pin a version (`APP_TAG`); do not put a TLS-terminating CDN or proxy you do not control in front of the app (it can then serve code); keep the domain's DNS and registrar accounts secure with 2FA.

## 4. Metadata the server sees

Derived from the database schema (`backend/internal/db/migrations`) and the live hub. Nothing here is encrypted by the protocol.

| Data | Where | What it reveals |
|---|---|---|
| User id (random UUID), role, admin label (free text the admin may set), disabled flag, created time | `users` | That an account exists. Do not put real names in the label. |
| Device id, identity public key, created time, **last seen as a date** and **last activity time to the minute** (`last_seen_at`, see ADR-003) | `devices` | The account's key; activity (day for the admin screen; minute precision for presence: written when a connection closes and at most once a minute while connected). Readable by anyone with database access whatever the user's presence setting. |
| Signed prekeys (public) | `signed_prekeys` | Key rotation times. |
| SHA-256 of the session token, created and expiry time | `sessions` | A login exists (90 days, sliding). |
| User id, role, **presence setting** (`show_presence`, default on) | `users` | Whether the user shares online / last seen with their direct-chat peers. |
| Chat id, kind (direct/group), created time, **message count** (`last_seq`) | `chats` | That a conversation exists and how many messages it has had. |
| Who is in which chat, role, who invited whom (`invited_by`), join proof, join/leave times, **delivered and read positions** | `chat_members` | The social graph, who joined when, and how far each member has received and read (read receipts are visible to the server and to other members). |
| Invites: creator, chat, expiry, uses, revocation; who redeemed which invite and when | `invites`, `invite_redemptions` | How people were connected. The invite secret is not stored (it is in the link fragment). |
| For each message: chat, sequence number, sender **device**, client message id, **envelope**, **server timestamp** | `messages` | Who wrote in which chat and exactly when. The envelope is opaque; its size is padded to a multiple of 256 bytes (+ fixed overhead) so exact length is hidden, but the size class and the sender-key counters in its 10-byte header (`skId`, `n`) are visible (they reveal how many messages one sender key has sealed). |
| Sender-key hand-overs: recipient device, sender device, chat, size, time (deleted on acknowledgement) | `device_messages` | That keys were distributed (membership changes, rotations). |
| For each upload: id, chat, uploader, **ciphertext size**, completion times; the blob itself | `media`, `chat_media` volume | That a file of about this size was shared in this chat. Content, type and name are encrypted. |
| Push subscription: endpoint URL, public keys, creation, failures, last error, last success time | `push_subscriptions` | Which push vendor a device uses; when a push last succeeded (only if notifications are enabled). |
| Settings: registration mode, hash of the setup token, VAPID key pair | `settings` | Server configuration. |
| Live connections (memory only): which users are online, from which socket | hub | Presence of an account at a given time. Since ADR-003 this is also pushed (`presence` frame, `GET /api/presence`) to the **direct-chat peers** of a user who keeps "Show when I was online" on and who keep it on themselves: only users who share an ACTIVE one-to-one chat, never group members, strangers or admins (enforced in the server's queries). Turning the setting off hides you and, reciprocally, stops the server from telling you about others. There are still no typing indicators. |
| Call signalling: caller, callee, call id, time of each relay frame (the content is sealed) | WebSocket relay | That user A called user B at time T. |
| IP addresses | network layer | The server process and Caddy see client IPs. The app logs no IPs at all (`LOG_IPS` is parsed but has no effect), Caddy's access log is discarded, and rate limiting keeps them in memory only. Your host, firewall or hypervisor may log them. |

**Presence (ADR-003).** A contact who shares a direct chat with you (and has the setting on) learns when you are online and when you were last online, to the minute; turn "Show when I was online" off in Settings to stop that. The server operator can always see `last_seen_at`. Presence frames never trigger push notifications and nothing about them is logged.

The server also learns, from TLS, that clients connected to your domain (SNI) and their timing and volume.

What the server cannot see: message text, names, avatars, chat titles, file names or contents, voice recordings, call media, search queries, private keys, passphrases.

Retention: ciphertext is deleted once every active member of the chat has acknowledged it **and** `MESSAGE_RETENTION_DAYS` (default 30) have passed. Uploaded files follow the rules in [MEDIA.md](MEDIA.md). Sessions expire after 90 idle days. Superseded prekeys are purged after 30 days.

## 5. Key management

- **Identity key** (ECDSA P-256) and **signed prekey** (ECDH P-256) are created in the browser as non-extractable `CryptoKey`s and stored in IndexedDB. The server only ever sees the public keys.
- **Local data key** (LDK): 32 random bytes. It encrypts message bodies, previews, drafts, sender-chain state and the search index master key at rest, per record (AES-256-GCM). It is wrapped by a device key stored in IndexedDB (this protects against casual inspection, not against someone who controls the browser profile) and, **if you enable the app lock**, additionally by a key derived from your passphrase (PBKDF2-SHA256, 600,000 iterations). Locked = the LDK is not in memory.
- **Sender keys**: one per chat and sending device; a hash chain, so each message uses a fresh key and consumed keys are overwritten. The advanced chain state is persisted *before* a message is sent, so a crash cannot reuse a key. If the chain state is restored from an older copy, the sender key is rotated.
- **Rotation**: on member removal or leaving (mandatory), after 7 days, after 1000 messages, and when a member's identity key changes.
- **Signed prekeys** rotate every 7 days; old private prekeys are deleted 30 days later (this bounds how long a stolen prekey can open captured key hand-overs).
- **Session**: after registration the browser logs in by signing a server challenge with the identity key; the session cookie is `HttpOnly; Secure; SameSite=Strict`, 90 days sliding. A lost cookie is replaced silently.
- **Recovery**: none. The keys exist only on the device (section 6).
- Primitives are the browser's WebCrypto only; the protocol is specified in [PROTOCOL.md](PROTOCOL.md) and verified against an independent Go implementation with shared vectors in both Chromium and WebKit.

## 6. Known limits (v1)

- **One device per account. A lost, wiped or replaced phone is a lost account and history.** There is no key backup or device linking yet (roadmap).
- **"Erase this device" (Settings, last row; any role).** One confirmation, then the device forgets everything: the server session is revoked (best effort, 4 s, works offline), the push subscription and server row are removed, the search index, every IndexedDB database of the origin (chats, keys, high-water marks, settings), localStorage/sessionStorage, the service-worker caches and the service worker are deleted, the page title and badge are cleared and the app restarts as a first run. A `wipe-pending` marker (localStorage plus an IndexedDB tombstone) is written first and removed last, so an interrupted erase is finished before anything is shown on the next launch. Tests: unit scan of fake IndexedDB/localStorage/caches after the erase, and an e2e on Chromium and WebKit that checks `indexedDB.databases()`, `caches.keys()`, localStorage, service-worker registrations and that the old session cookie gets 401. **Limits:** the server keeps the ciphertext (and the account row) until retention removes it, and your contacts keep their copy of everything you sent; the account is unrecoverable afterwards (no key backup); the browser or OS may keep artifacts outside the origin's storage (screenshots, app-switcher thumbnails, clipboard, files you saved or shared, keyboard dictionaries, OS notification history), and flash storage does not guarantee that deleted bytes are physically overwritten (use device encryption). Without the app lock, local data is readable by whoever holds the unlocked device until you erase it. In the UI this action is called "Sign out of this device" (Settings, section Account, and "Sign out and start over" under "Forgot passphrase?" on the lock screen); "Delete account" additionally removes the account on the server first (next item).
- **Server-side account deletion (`DELETE /api/me`, Settings).** For a user who lost the app-lock passphrase (the account is then unrecoverable): the account leaves all chats, its sessions, push subscriptions and live connections are removed, and it is marked disabled and deleted, which frees its `MAX_USERS` seat. An admin cannot re-enable it. The last enabled admin is refused (`last_admin`). **Limits:** it does not delete anything from other people's devices (contacts keep their copy of everything you sent); the ciphertext and media of the chats stay on the server until the retention job removes them, and the (blind) account row remains as a tombstone. This is an erase of access, not of history.
- **Deleting messages is a request, not a guarantee.** "Delete for everyone" sends an encrypted control message that honest clients obey: they erase the content (body, envelope, search-index entry, cached decrypted media) and keep a tombstone. Only the original sender's own messages can be deleted this way (checked on every receiving device against the authenticated sender; a forged delete from another member is ignored). **Limits:** the ciphertext stays on the server until the normal retention purge (the server is blind and unchanged by this feature; the uploader's attachment blobs are asked to be dropped best effort); a recipient may already have copied, forwarded or screenshotted the content, and a modified client can ignore the request; a device that was offline gets the delete when it reconnects; OS notification history, app-switcher thumbnails and flash-storage remnants on a recipient's device are out of the app's reach. "Delete for me" only erases on this device and tells nobody.
- **"Forwarded from <name>" is only as trustworthy as the forwarder.** The name in a forwarded message is a plain snapshot written by the person who forwarded it (`fwd.name`, <= 64 characters, sanitised on receipt). It carries no signature of the original author, so a malicious or modified client can claim any name; the envelope signature only proves who the forwarder is. The UI shows it as plain text (never a link, no avatar) and does not call it verified. Replies are weaker still in what they reveal and stronger in what they check: a reply carries only a reference (message id and the claimed sender id), the quote is resolved from the receiver's own store in the SAME chat and shown only if the stored message really came from that sender, otherwise "Original message unavailable"; nothing of the quoted content is copied into the reply, so deleting the original removes it for everyone. Forwarding an attachment re-encrypts it with a fresh key for the target chat; the server sees only another ciphertext upload.
- **Archive and "Delete chat" are local.** Archive only hides a chat on this device (nothing is sent). "Delete chat" leaves the chat on the server (if still active) and erases it from THIS device: messages, outbox, drafts, keys of the chat, stored invite links, search entries and cached media. It does not delete anything for anybody else: **the ciphertext stays on the server until the retention job purges it, and the other members keep their own copies.** A small marker (chat id and time, sealed at rest, 30 days) stays on the device so the server cannot bring the chat back; the per-chain high-water numbers in the separate `hw` database and the person's contact/trust record (shared with other chats) are kept. The OS may still keep notification history, thumbnails and flash remnants (see "Erase this device"), and the search index is cleaned by tombstones that compaction drops later. In the rare case that the local store fails while the stored invite links of the chat are being removed, such a link record can remain until the next list of active links prunes it. Archived chats still count towards the app and tab unread badge (the drawer and the Archive list show their own counts). Whoever holds the unlocked device before the delete could have copied the messages.
- **Push notifications leak timing to the browser vendor** (Google, Apple, Mozilla): a push happened, when, for which device. Content is never in the push. Where those services are blocked, notifications do not arrive while the app is closed. Notifications are opt-in.
- **TURN sees IP addresses.** Calls go through your own coturn relay by default so the two parties do not see each other's IPs, but your server sees both. The *Direct connection* setting lets the peer see your IP. coturn logging is off by default.
- **TURN credentials outlive a disabled or deleted account.** `/api/turn` hands out coturn REST credentials (HMAC of an expiry timestamp) that coturn validates statelessly, so a credential issued just before an account was disabled, deleted or logged out stays usable for relaying traffic until its TTL ends (1 hour as issued by `/api/turn`). The server cannot revoke it without rotating `TURN_SECRET` (which invalidates everyone's credentials at once). Accepted: the credential gives relay bandwidth only, never access to messages.
- **Calls without TURN (`STUN_URLS`, no `TURN_SECRET`).** There is no relay: the peer sees your IP address, and the STUN operator you chose sees that your IP asked. Media stays DTLS-SRTP, signalling stays sealed and signed with the DTLS fingerprint pinned, so the server still cannot MITM a call. The client has no built-in STUN address (it comes from the server response) and the server logs nothing about it. Setting `TURN_SECRET` switches back to relay-only. The saved relay-only choice protects against the other person, not against a malicious server: a server that answers `direct:true` makes the client use direct connections (the server already controls the signalling path, so this adds only the IP exposure to the peer).
- Calls were tested against a real coturn container, not under load. The default relay range is 200 UDP ports, which bounds the number of simultaneous relay allocations; capacity per call was not measured.
- **Read receipts are on and visible to the server**; there is no setting to turn them off yet.
- **Web Push, iOS**: the app must be installed to the Home Screen (iOS 16.4+).
- **No Double Ratchet** (see section 2) and **no deniability**.
- **Traffic analysis** (sizes, timing, who is online) is not defended against beyond padding.
- **Backups** (pg_dump, media volume) contain ciphertext and the metadata of section 4; protect them like the live server.
- The admin can disable accounts and change the registration mode, and sees user ids and the labels they set. The admin cannot read content.
- Clock skew between a client and the server affects only displayed times and prekey rotation, not message order (server sequence numbers).

### Profile photos
A photo travels only inside the end-to-end encrypted `profile` message (PROTOCOL.md 5c): the server never sees it, it is not in push payloads or notifications, not indexed by search and never attached to forwards. It is visible only to people who share a chat with you (they receive your profile message); everyone in a group sees it, including members you did not choose. It is stored in the sealed contact record (wiped with the rest on lock/sign out/erase like names). The client re-encodes every photo to a 128x128 JPEG and drops all metadata segments (EXIF/GPS, XMP, ICC, comments), so location data of the original does not leave the device; the pixels themselves are of course shared. A change is re-sent into every active chat (cost: N x about 4-16 KB, coalesced). Receivers accept only a strictly validated JPEG (<= 24,000 base64 characters); anything else (SVG, other types, `data:` URLs) is dropped. A removal is `""`: peers delete their copy, but a peer who saved or screenshotted the picture keeps it.

Lock clears UI-layer plaintext (decrypted media, previews, replies, search results, avatars cache, overlays) through `app/lockCleanup.ts` hooks; new UI caches that hold plaintext must register a hook. Honest limits of forwards and photos: the "Forwarded from" name is asserted by the forwarder and cannot be verified by the receiver (it is shown as plain text, sanitised, never linked to an account); and when a contact's key changes, their photo stays shown until a new profile message arrives from them.

### Members can invite (and bring new people onto the server)

In a GROUP chat every active member may create invite links (the group admin alone removes members and renames). A member's invite is a group
invite: multi-use (up to 50), valid at most 30 days, revoked when its creator leaves or is removed, deletable by its creator, the group admin or a
server admin. Trust inside the group is unchanged in kind: the new person is verified by the member who invited them, and the others trust them
through that member's signed vouch (details and limits: CLIENT-ENGINE.md section 7). Consequently trusting a member means trusting whom they invite.
A chat invite redeemed by a person who has no account registers them while the registration mode is `invite` (a chat invite is accepted at
registration; `MAX_USERS` still applies), so any member of any group can add NEW accounts to the server even though only server admins can create
REGISTRATION invites. If that is not acceptable set the mode to `closed` once everyone has joined (the checklist below), keep `MAX_USERS` low and
make groups only with people you trust to invite carefully; an admin can disable accounts and delete any invite.

## 7. Operator hardening checklist

1. [ ] Domain you control; registrar and DNS accounts protected with 2FA. DNS A/AAAA points at this server only.
2. [ ] Firewall: allow 80/tcp, 443/tcp+udp (and 3478, 5349, 49152-49551 only if you run calls). Postgres and the app have no published ports by default; keep it so.
3. [ ] `POSTGRES_PASSWORD` random, at least 24 random characters (`openssl rand -hex 24` gives 48), `TURN_SECRET` random (`openssl rand -hex 32`); `.env` readable only by you, never committed. To rotate the Postgres password, first run `ALTER USER chat PASSWORD '...'` inside the running database, then change `.env` and restart: the data volume keeps the old password, so editing `.env` alone locks the app out.
4. [ ] `REGISTRATION_MODE=invite` (default) or `closed` once everyone has joined. Do not leave `open` on a public host.
5. [ ] Run a pinned release (`APP_TAG=v1.x.y`), update deliberately: `docker compose pull && docker compose up -d`. Prefer an image you built or whose provenance you checked.
6. [ ] Host: full-disk encryption (the volumes hold ciphertext and metadata), automatic OS security updates, no other services on the machine that you do not need, SSH keys only.
7. [ ] Logs: the app logs no IPs (`LOG_IPS` has no effect) and Caddy's access log is discarded (keep it so); check that your Docker logging driver, reverse proxy, firewall and hypervisor are not recording connection logs you do not want.
8. [ ] No TLS-terminating third party (CDN, "proxy" feature of a DNS provider) between users and the server, since it could serve or alter the app. The Cloudflare Tunnel mode (section 8a) knowingly accepts exactly this trade-off: use it only if you trust Cloudflare as much as you trust your own server.
9. [ ] If you use your own reverse proxy: forward `Host` and WebSocket upgrades, set `TRUST_PROXY` correctly, keep the app port bound to localhost or a private network, and add `Strict-Transport-Security` there too.
10. [ ] Retention: lower `MESSAGE_RETENTION_DAYS` if your threat model prefers less stored ciphertext; check disk with `docker system df -v`.
11. [ ] Backups: `pg_dump` and a media volume archive to storage you control, encrypted at rest; test a restore (`scripts/verify-compose.sh` does it on a throwaway stack). **Never** `docker compose down -v`.
12. [ ] Tell users: enable the app lock with a long passphrase; verify safety numbers with the people who matter (Verified chats created from an invite link already are); install the app to the Home Screen; know that a lost phone means a new account.
13. [ ] Avoid personal data in the admin label of accounts.
14. [ ] Know your jurisdiction: running a service can carry obligations even when you cannot read the content.

## 7a. Operational notes

- **The Docker log contains the live admin setup link until the first admin registers.** Anyone who can read `docker compose logs app` can become the admin. Complete setup immediately, or rotate by restarting with `ADMIN_SETUP_TOKEN` set to a new value. After the first admin exists the link no longer works.
- **The repository checkout is required to run the stack:** `deploy/Caddyfile` is bind-mounted from it and the container names are fixed, so there is one stack per host.

## 8. In regions that block messengers

- The app is one origin: your domain. There is nothing else to block (no CDN, push gateway of ours, analytics or fonts). If the domain or IP is blocked, availability is lost. The installed app still opens (the shell is cached), shows local history and queues what you send until the connection returns.
- Use a domain and a host not associated with you. The installed app is bound to its origin, so moving to a new domain means a new account (and no history) in v1: decide in advance how you would tell people.
- Web Push may be unreachable; plan for "open the app to receive".
- Calls: TURN over TLS on 443 on a second IP ([CALLS.md](CALLS.md)) is the only variant that survives networks permitting nothing but HTTPS; UDP is often throttled. Encrypted media is still WebRTC and may be fingerprintable by DPI.
- Cloudflare-fronted deployments add a third party that can block or alter the service (section 8a).
- This project does not hide that you connect to a server and does not use traffic obfuscation or pluggable transports. Combine with a VPN or similar only if you understand its trust implications.

## 8a. Cloudflare Tunnel mode (what Cloudflare can see and do)

README: *Behind a Cloudflare Tunnel*. TLS ends at Cloudflare, not at your server, so Cloudflare (and anyone who can compel or compromise it) is in the position of the server operator on the network path:

- **It sees all HTTP metadata**: which IP connects when, to which path (`/api/...`, `/ws`), request/response sizes and timing, cookies and headers (including the session cookie, so it could replay a session), and the WebSocket frames. Everything in section 4 plus client IPs, and the IPs are then in Cloudflare's logs, not only yours. The app's "no IP logging" promise covers the app and Caddy only.
- **It sees ciphertext only for message content.** End-to-end encryption still holds against passive observation: message text, names, files and call signalling are sealed in the browser. Metadata is not protected.
- **It can serve modified JavaScript.** This is the web-app trust problem (section 3) moved one hop out: a TLS-terminating party can replace the app code, remove the CSP, or add a script that exfiltrates keys, and E2EE would then be defeated for users who load it. Nothing in the app can detect this. Installed apps (the cached shell) only update when the user taps Update, which narrows the window but does not close it. If your adversary can pressure Cloudflare, do not use this mode (Caddy on your own address, with its own certificate, has no third party).
- **Cloudflare may block, challenge or rate-limit** clients (Bot Fight Mode, Access, WAF challenges, country blocks). Those break `/api` and `/ws`; keep them off for the hostname.
- **Censorship:** Cloudflare's address ranges are blocked or throttled in some countries, and some networks block `*.trycloudflare.com`/Cloudflare entirely; a tunnel hostname is then unreachable even though your server is fine. Conversely, blocking one server IP is harder when many sites share Cloudflare's IPs. Neither is a measured claim.
- **Calls bypass the tunnel.** coturn must be reachable directly (a DNS-only record). That exposes your server's real IP to anyone who resolves the TURN host and to every caller who uses a relay-less (`Direct connection`) call. If hiding the origin IP matters, do not enable calls in this mode.
- **Client IPs for rate limits** come from `CF-Connecting-IP` (`TRUST_CF_CONNECTING_IP=true`) or the right-most `X-Forwarded-For` entry, and only when the direct peer is a private or loopback address. If the app port were ever published to the internet, a client could not spoof them (a public peer is never trusted) but all users behind the tunnel would share one rate-limit bucket if the headers were missing: keep `app` unpublished. Keys are validated IP addresses, IPv6 is bucketed by its /64 prefix, and each limiter is capped at 100 000 keys (new keys are refused when full), so address rotation cannot grow memory or buy fresh buckets.
- Never put the tunnel token in git or in an image: whoever holds it can run a tunnel for your hostname.

## 9. Automated security checks

- Server: security headers on every response (tests), every Playwright test runs against the real server's headers and fails on any CSP or Trusted Types violation the app itself causes (a fixture, `web-ui/e2e/fixtures.ts`), rate-limit and origin-check tests, SSRF guard for push endpoints, quota and upload-limit tests with mutation checks (see [TESTING.md](TESTING.md)).
- Crypto: shared vectors (Go reference vs TypeScript), property tests (bit flips, wrong ids, replay, reordering, truncation), tamper tests for media, rollback tests.
- Plaintext-at-rest scans: tests dump IndexedDB and the search index and fail if a marker word appears.
- CI also runs `staticcheck`, `govulncheck` and `npm audit` (informational) on every push.

## 10. Reporting a vulnerability

Please report privately: use GitHub's **Security** tab of this repository, *Report a vulnerability* (a private security advisory). Do not open a public issue for something exploitable. Include what you saw, the version (`docker compose logs app` prints it at startup) and steps to reproduce. There is no bounty. If you operate a server and suspect it is compromised, rotate `POSTGRES_PASSWORD`, `TURN_SECRET`, and tell your users; since no keys are on the server, their message history stays confidential, but a compromised server may have served modified code, so users should re-install from a clean source.
