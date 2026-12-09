# ADR-010: Force update (`FORCE_UPDATE`)

Status: accepted. One environment variable: `FORCE_UPDATE=on|off`, default **on**.

## Problem
A phone with the installed app can stay on an old build for days: the browser re-fetches `/sw.js` only on a navigation (cold start), at most once per 24 h after a functional event (push), and clients before v1.7.1 do not look themselves when resumed. Installed old clients cannot be reached by code that is not already in them.

## What `FORCE_UPDATE=on` does (everything under this one flag)
1. The server prepends one line, `self.__FORCE_UPDATE__=true;`, to `/sw.js` when it serves it (`backend/internal/webui`). The bytes of `sw.js` therefore differ from the unmarked file (flipping the flag is itself seen by browsers as a new worker). `Cache-Control: no-store` is unchanged, there is still no ETag.
2. A new worker that finds the marker and took over from a DIFFERENT build (the `kv` key `build`, never on first install or the same build) posts `{type:'force-update', build}` to every window (`sw/force.ts`, `sw/sw.ts`).
3. A page of this version that receives it with another build id than its own puts itself in the normal "update waiting" state (`pwa/register.ts`): the same safe path as `controllerchange` (busy probes: call incl. ringing, recording, upload, any open layer, first-run flows; hidden 2 s / idle 45 s / fresh untouched page; otherwise the "Update available" card). It reaches pages that missed `controllerchange` (frozen, restored from the back-forward cache).
4. Together with the build id announced in the WebSocket `welcome` and `/version.json` (PUSH.md, "Updates behind Cloudflare") this is the whole mechanism for NEW clients.

`FORCE_UPDATE=off` removes only 1-3: no marker, no message. The `welcome.build` / `/version.json` checks, the menu item and the normal service-worker update stay (they are an update CHECK, they have no extra power).

## What it cannot do, and why
- It cannot reach an old client whose service worker never looks for `sw.js`. The levers that exist for already installed v1.6.0/v1.7.0 (read from the tags): (a) a navigation (cold start) makes the browser fetch `/sw.js`; (b) a real incoming message push is a functional event and triggers an update check at most once per 24 h (service-worker spec, soft update) - normal chat traffic already exploits this; (c) after the worker takes over, the old page's own updater reloads it (hidden 2 s or 45 s idle, never in a call/recording). Nothing else in an old client reads server input that could start an update: unknown WebSocket frames are ignored, response headers are not interpreted.
- **No `WindowClient.navigate()` of pages that do not answer.** Old pages already reload themselves safely after `controllerchange` (point c); a worker cannot know about a call in a background tab, so a forced navigation could cut a call or a recording for no gain. Not implemented, and there is no second variable.
- **No wake-up push.** The old worker (v1.6.0 and v1.7.0, `sw.ts`/`text.ts`) shows a notification for EVERY push (`parseKind` returns `m` unless the payload says `c`): a nudge push would show "New message" with nothing behind it, and kind `c` would ring like a call. Not implemented. (A real push already triggers the update check, see b.)
- **Never `Clear-Site-Data` with `storage`, `cookies` or `executionContexts`.** It would wipe IndexedDB, which holds the user's end-to-end keys and messages: irrecoverable without the recovery code. Rejected for good; the hard reset in the app (explicit user tap, PUSH.md) removes only the worker and the Cache Storage.

## Security analysis
- No new power: the server already serves every byte of the app, including `sw.js`; telling a client "a new build is there, reload when safe" adds no trust. A compromised server could always ship hostile code (SECURITY.md section 3); this flag does not change that and gives no access to keys, cookies or storage.
- Who can trigger it: only whoever deploys a new build to this server (the new worker announces itself). No endpoint, no client-to-client path, no remote command; the message is sent by the worker to its own origin's windows.
- Abuse: the message carries only a build id; pages ignore it when it equals their own build. A repeated message cannot loop: the updater's loop guard (30 s) and busy probes apply. Nothing is cleared.
- Safe to leave on. To switch off: `FORCE_UPDATE=off` in `.env` and `docker compose up -d`; the next `sw.js` has no marker.

## Tests
Go: flag parsing (`config`), marker on/off, bytes differ, caching headers unchanged, no marker in other files (`webui`). Web: `sw/force.test.ts`, `pwa/register.test.ts` (message handling), e2e `update-check.spec.ts` (on and off on a real server).
