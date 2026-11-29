# UI (S4b): layout rules, motion, performance, i18n

Code: `web-ui/src/{app,ui,i18n,features/*}`, styles in `web-ui/src/styles/*.css`. The UI only talks to the engine API (`docs/CLIENT-ENGINE.md`).

## Layout rules
- >= 768 px: grid `[sidebar var(--sidebar-w)] [resizer] [main]`; < 768 px: one pane, `main` slides in over the list (`transform` 200 ms) and the URL carries the state (`/`, `/c/:id`, `/c/:id/info|invite|safety/:uid`, `/new`, `/settings`), so browser back works.
- Sidebar width: CSS variable written by the drag handle (pointer capture, rAF, no re-render), clamp 260-480 px, `localStorage` (try/catch), double-click resets to 340, arrows/Home/End when focused; `min-inline-size: 260px` avoids layout shift.
- Every screen has one primary action; labels are short; there are no helper paragraphs. Screens (new chat, info, settings, invite, safety) are lazy chunks sliding over the chat (full-screen on phones, 440 px panel on wide screens).
- Touch targets >= 44 px, text inputs 16 px (no iOS zoom), `env(safe-area-inset-*)`, focus-visible rings, logical CSS properties only. Works down to 320 px (e2e asserts no horizontal overflow).
- Composer: pill + textarea, `field-sizing: content` when supported (capped at 40 % of the visual viewport via `--vvh`), otherwise one measure on an off-screen twin textarea and a px `block-size` (transition-able). Send button is mounted only while there is text (scale+opacity pop). Enter sends only with `(hover:hover) and (pointer:fine)` and no IME composition; on touch Enter is a newline. The send click keeps focus (keyboard stays open). `visualViewport` drives `--app-h/--app-top` so the composer stays above the keyboard.
- Message list: own bubbles right (tinted accent), others left; tails/grouping per sender run (< 5 min); sticky date pill (pinned element for the governing day), "New messages" divider before the first unread; ticks inside own bubbles (clock / check / 2 grey / 2 accent / failed + tap-to-retry via one delegated listener); links are `<a rel="noopener noreferrer">` nodes, never HTML; a visually hidden `role=status` region announces incoming text.
- Engine state: one `chats` signal (previous object reused when its visible signature is unchanged, so memoized rows skip), engine events are coalesced to one flush per animation frame, per-chat message refresh is single-flight (newest 80 re-read; older pages kept).
- Passive tab (`engine.tabState === 'passive'`): one calm screen with one button; nothing is sent from it.

## Motion tokens
`--dur-fast 150ms`, `--dur 200ms`, `--dur-slow 220ms`, `--ease cubic-bezier(.2,.8,.2,1)`. Only `transform`/`opacity` animate (slide 200 ms, message appear 8 px + fade 220 ms, send pop 150 ms, chat-list FLIP 220 ms). `will-change` is set only while a FLIP runs. No `backdrop-filter`; shadows only on the composer pill, bubbles (1 px) and the open screen. `@media (prefers-reduced-motion: reduce)` forces 0.01 ms animations/transitions and FLIP is skipped (e2e checks the computed duration).

## Performance
- Build target `["es2020","chrome109","safari16.4","firefox115"]`: the browser floor is Chrome 109+, Safari 16.4+ (iOS 16.4+ for the installed app), Firefox 115+. An Android 7 phone meets it only when Google Play can still update its Chrome (or WebView) to such a version; we did not test any Android 7 device, and the exact last Chrome version offered for Android 7 was not verified here. Budget: initial JS <= 110 KB gzip; measured **52 KB** (`npm run check:bundle`, also asserted by `src/bundle.test.ts` after a build). Lazy chunks: QR (7 KB), settings, admin, group info, invite, safety, ru/uk dictionaries.
- Chat list rows: `content-visibility:auto` + `contain-intrinsic-size`; hover styles only under `@media (hover:hover)`.
- Message list: windowed (see below), rows measured in one read pass after commit (+ one ResizeObserver for late changes), manual scroll anchoring (prepend, measurement corrections, keyboard), memoized bubbles, no per-message listeners.

## Virtual list decision (10k messages)
Spike (`web-ui/spike`, `node spike/run.mjs`; 10 000 variable-height rows, 420x800, Chromium with 4x CPU throttle, 240 fling steps up + 240 down, then a 40-row prepend while scrolled to the middle):

| | frame p50 / p95 / p99 / max (ms) | DOM rows | prepend drift (px) | cost |
|---|---|---|---|---|
| hand-rolled `ui/VirtualList` | 16.7 / 16.8 / 16.8 / 33.4 | 23 | 0 | ~2 KB gzip, no shim |
| virtua `VList reverse shift` under `preact/compat` | 16.7 / 16.7 / 16.8 / 16.8 | 19 | 0 | +virtua and the compat layer (spike bundle with both: 13.2 KB gzip) |

Both hold 60 fps and keep the anchor under prepend. Decision: **hand-rolled**, because it needs no `preact/compat` aliasing (the app otherwise uses plain preact), has no extra dependency, and also handles the date pin, first-unread placement and keyboard resize that we need. virtua stays a drop-in fallback if a real-device problem shows up (the spike page is kept). Bugs found by the spike and fixed: unmeasured rows use a constant estimate (a moving average shifted the whole unmeasured region on every measurement) and scroll handlers read items through a ref (a stale closure re-anchored to the wrong row after a prepend).

App-level smoke (`e2e/perf.spec.ts`, real stack, 10 000 messages from a headless engine peer, Chromium 4x CPU throttle, 240 up + 240 down flings of 700 px): frame time p50 16.7 ms, p95 16.8 ms, p99 33.4 ms, max 50 ms (478 frames), 26 rows in the DOM.

## First-run flow and optional extras
Nothing nags: the **app lock** (passphrase) is optional, off by default and lives only in Settings with a one-line explanation. Order: language -> name -> **install** -> notifications. After sign-in a one-time full-screen "Install the app" step (`features/notifications/AskInstall.tsx`, flag `install-asked`, set on either answer) comes first, because iOS web push only works from the installed app: with a captured `beforeinstallprompt` (Chromium/Android; Android waits up to 1.5 s for a late event) a big "Install" (calls `promptInstall()` from the tap) and "Not now"; on iOS Safari in a tab the 2-step "Tap [Share] then Add to Home Screen" with "Got it" (no install button exists there). Skipped when already installed (standalone), answered before, or when the browser offers nothing (desktop without a prompt). Settings keeps its Install row. After the first sign-in (and once for registered users who were never asked, flag `notif-asked` in localStorage) a single full-screen step offers notifications: "Turn on" (the tap is the user gesture for `enablePush`) or "Not now". It is shown only when notifications can actually be turned on (`readState() === 'off'`); blocked, unsupported, unavailable, already on and the iOS-in-a-tab case skip it (the iOS install hint stays in Settings).

**Voice recording strip.** While recording, `.rec` covers exactly the message field (same box, 24 px radius; the field border is a whole 1 px so the boxes match at any pixel ratio). Its round send button is the normal `.send` (44 px, the same slot as the mic) with the field's own inset on every side; the held mic grows 1.5x over the strip, so the hint keeps clear of it. Asserted in `e2e/media-voice.spec.ts`.

## Account screens (recover, forgot passphrase, sign out, delete)
- **Recovery ("Account not found").** Full screen when `engine.accountGone` is set (the server was reset or the account was removed/turned off): a title, one sentence ("This server no longer has your account. It may have been reset or removed." or "This account was turned off or deleted.") and one big "Start over" button that erases the device and restarts as a first run (language picker, then link and name). A setup/invite link this page was opened with is re-opened after the wipe (`/setup#...`, `/j#...`), so it is not lost. Detection rules: `docs/CLIENT-ENGINE.md` section 15.
- **Lock screen.** A text button "Forgot passphrase?" under the form opens a calm panel: the passphrase cannot be recovered, messages on this device are lost, contacts keep their copy. Buttons: Cancel (default focus, Escape too), "Sign out and start over" (erases this device; the server account stays) and "Delete my account" (red; deletes it on the server with the session cookie, then erases; if the server cannot be reached or the session is gone the device is erased anyway and the first-run screen says once that the account could not be removed and the admin can turn it off; the last admin is told why it cannot and nothing is erased).
- **Settings, last section "Account".** "Sign out of this device" (the former "Erase this device": removes everything from this device, the account stays on the server) and "Delete account" (confirm dialog, Cancel default, same outcomes as above). Admin screen: deleted users show "Deleted" and have no enable/disable button.

## i18n rules
`src/i18n/{en,ru,uk}.json`, flat keys, `{name}` interpolation, plurals as `key_one|few|many|other` chosen with `Intl.PluralRules` (fallback `_other`, then English, then the key). Default language from `navigator.language`, switchable in Settings (persisted). On the very first open of an unregistered device (no saved `lang`) a full-screen picker (English / Русский / Українська, native names, detected one first and highlighted) comes before the invite-link and name steps; one tap saves it. It never shows for a registered device or once `lang` is saved. en is bundled, ru/uk load on demand. A unit test checks identical key sets and that every literal `t('...')` exists. No string concatenation for sentences; times/dates use `Intl.DateTimeFormat`.

## Extension points
All in `web-ui/src/ui/extensions.ts` (+ `ui/slots.ts`, `ui/overlays.tsx`); a stage adds its UI by registering a component, never by editing shared components. Hosts render nothing for an empty slot (no dead buttons); registered components return `null` when they do not apply. Registrations are reactive (can be added/removed at runtime, e.g. after a lazy chunk loads). `register(id, order, Component)` returns an unregister function; lower `order` renders first.

| Slot | API | Props | Notes |
|---|---|---|---|
| Chat header icons | `headerActions.register` | `{chat: ChatSummary}` | between the title and the Verified shield; 40 px icon buttons, 0-3 fit at 320 px (title ellipsizes) |
| Composer left | `composerLeft.register` | `{chatId, hasText}` | attach; inside the pill, before the textarea |
| Composer right | `composerRight.register` | `{chatId}` | mic; rendered only while the input is empty. With text the send button (scale+opacity morph) replaces it; with no mic registered nothing shows when empty |
| Bubble content | `bubbleKinds.register(kind, Component)` | `{msg: MessageView}` | `text`, `call` built in; later `photo`/`file`/`voice`. Unknown kind = calm "Not supported yet" bubble |
| Chat-list header | `listHeaderExtras.register` | none | global search field under the list header |
| Chat-list override | `setListOverride(node \| null)` | - | replaces the chat rows (search results) while set |
| Overlays | `openOverlay({id, label, render(close), onClose})` -> close | - | full-screen layers (call, media viewer): `role=dialog aria-modal`, focus trap + focus restore, Escape and browser/hardware back close the top layer (one history entry per layer), fade/scale 200 ms (off under reduced motion) |

Toasts appear below the header (top centre) so they never cover the newest messages or the composer. Times use the app language (ru/uk 24 h); English follows the browser's English variant (en-US 12 h, en-GB 24 h), else 24 h.
