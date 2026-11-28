# Media (S5): photos, files, voice

Code: `web-ui/src/media/**` (pure logic), `web-ui/src/features/media/**` (UI, registered through the slots), `web-ui/src/engine/{media.ts,body.ts}`, `backend/internal/media`, migration `0010_media.sql`.

## Wire format
Bodies (`engine/body.ts`, strictly validated on receive): `photo` (first photo in the body, album extras in `more`, max 10, `caption`, `bg` average colour, 32 px `thumb`), `file` (`name`), `voice` (`duration`, 64 x 0..255 `waveform`). Every attachment: `mediaId` (client UUID), `key`, `noncePrefix`, `ctSha256`, `mime`, `size`. Bodies are sealed like text (sealed at rest, persist-before-send via `engine/media.ts` -> `MessageService.enqueue`).

## Flow
Upload first, message second: the message exists only when every blob is on the server. Until then the composer tray shows a chip (thumb + progress ring, cancel, retry). Offline: the chip waits and resumes on `online`/backoff; the message is enqueued exactly once. Own photos/voice go straight into the decrypted cache.

## Backend
- `POST /api/media?id=<uuid>&chat=<uuid>&total=<ct bytes>&offset=<n>` body = one segment (<= 8 MiB, Content-Length required). Temp file `DATA_DIR/media/tmp/<id>.part` is the resume point (`GET /api/media/{id}/state` -> `{received,total,complete}`); a wrong offset is `409 {received}`; a cut segment is rolled back. The last segment fsyncs, renames atomically to `media/ab/cd/<id>`, then the row becomes `complete`. Idempotent for the same uploader.
- Limits: `MAX_UPLOAD_MB` (plaintext cap, default 100), `MEDIA_QUOTA_MB` per user (default 2048, includes reserved incomplete uploads), 20 upload starts/min/user, 20 req/s/device. Errors: `too_large`, `quota_exceeded` (413), `rate_limited` (429).
- `GET|HEAD /api/media/{id}`: active chat members only (others and unknown ids: `404`), `Range` supported, `Cache-Control: private, no-store`, `application/octet-stream`, `Content-Disposition: attachment`. `DELETE` by the uploader.
- Purge (hourly, `media.Service.Maintain` via `Run`; migration `0011_media_activity.sql` adds `media.updated_at`, bumped on every accepted segment). A blob is deleted when ANY of these holds:
  1. its chat no longer exists;
  2. it is complete AND `completed_at` is older than `MESSAGE_RETENTION_DAYS` + 1 day AND no message of that chat was created within 24 h after the upload started (i.e. every message that referenced it has been purged) AND no message created since the upload has a `seq` above the minimum `delivered_seq` of the active members (someone has still not received it);
  3. it is incomplete and had no upload activity (`updated_at`) for 24 h. Stray `tmp/*.part` files older than 24 h without a row are removed too.
  The check is a heuristic: the server cannot see which message references a blob (E2EE), so "a message exists right after the upload" stands in for "still referenced".

## Client pipelines
- Photo: `createImageBitmap(..., 'from-image')`; orientation checked against the JPEG header (size swap) and a one-time probe, manual EXIF transform otherwise; <= 1600 px, step-down by halves, JPEG q0.8 (drops EXIF/GPS), OffscreenCanvas worker (Trusted Types policy) with main-thread fallback; one photo at a time, canvases shrunk to 0 after use. Undecodable (HEIC): one line + "Send as file".
- Upload: 16 chunks (~1 MiB) per segment, deterministic encryption, incremental SHA-256.
- Download: streaming per-chunk decrypt, size + digest check, nothing exposed before everything verified; blobs coalesced every 4 MiB; files saved as `application/octet-stream`, name sanitised.
- Cache: bounded LRU of object URLs (24 MB weak / 96 MB), revoked on eviction, loaded when near the viewport, <= 3 concurrent downloads.
- Voice: `isTypeSupported` audio/mp4 (AAC) first, webm/opus when not; 24 kbps mono; 15 min; hold / slide-left cancel / slide-up or tap lock; tracks stopped on every exit; interruptions go to review. Playback: single shared `<audio>`, iOS unlock, 1x/1.5x/2x, scrubbing, `canPlayType` then the lazy WASM opus decoder, then download.

## Known gaps
Voice is recorded as audio/mp4 (AAC) where supported, webm/opus otherwise; webm/opus on Safari without an opus decoder plays through a lazy WASM decoder (~67 KB gzip, loaded on first use). The chat-list preview shows a localized "Photo" / "Voice message" label. Pending (not yet uploaded) sends do not survive a page reload. Encrypted-blob cache is not persisted. WebKit has no fake microphone: voice e2e is Chromium only.
