# ADR-014: UI polish batch: motion, fonts, menus, settings, wallpapers (2026-12-14)

Status: accepted (owner asked for a "live", Telegram-like UI; size budget may grow; fonts may be self-hosted, so the "system font stack"
rule of ARCHITECTURE.md is relaxed for own files; still NO third-party CDN/fonts/analytics). Implemented as contracts A (foundation) -> B, C, D.

## Facts found in code
- `ui/Lazy.tsx` caches by identity of the `load` fn; callers pass inline arrows (ChatList.tsx drawer, Shell.tsx, Settings.tsx) so EVERY open renders null
  first and mounts later (content appears mid-animation / pops). Fix: module-level stable loaders + idle/on-intent prefetch.
- Drawer has only an enter keyframe (200 ms, ease .2,.8,.2,1: ~80% of the move in the first 70 ms = reads as a jump) and unmounts at once on close.
- `base.css` ~393-404 forces ALL animation/transition to 0.01 ms under prefers-reduced-motion (Android "remove animations" / iOS "reduce motion" => no
  animation anywhere). Replace by an opacity-only fade for surfaces marked `.rm-fade`.
- ScreenHost uses a hard-coded 230 ms exit timer that must match the keyframe.
- Wallpaper wire: old clients turn an unknown preset id into the default background (`sanitize` -> NONE). Accepted; never rename/remove existing ids;
  new code keeps unknown ids matching `/^[a-z][a-z0-9-]{0,23}$/` as `kind:'preset'` and renders the default until it knows the id.

## 1. Tokens and motion (base.css; keep old names as aliases)
- Durations: `--dur-xs` 120, `--dur-fast` 160, `--dur` 260 (drawer/screen enter), `--dur-exit` 200, `--dur-slow` 320 (crossfade), `--dur-xl` 450 (gradient shift).
- Easings: `--ease-out` cubic-bezier(.22,1,.36,1) enter; `--ease-in` (.4,0,1,1) exit; `--ease-std` (.2,0,0,1) moves; `--ease-pop` (.34,1.4,.64,1) small overshoot; `--ease` = alias of `--ease-std`.
- Radii `--r-sm` 8, `--r-md` 12, `--r-lg` 16, `--r-xl` 22, `--r-pill` 999. Elevation `--elev-1/2/3` (dark: higher alpha + 1px inset hairline).
- `--surface-2` grouped background (light #f1f2f6, dark #0e1621); settings tile colours `--tile-blue/green/orange/red/purple/teal/grey`.
- Menu glass: `--menu-bg` + `backdrop-filter: blur(12px)` only under `@supports`. Rules: transform/opacity only; never animate width/height.
- `ui/motion.ts` (new): `reducedMotion()` (one shared copy), `usePresence(open, exitMs)` -> `{mounted, phase:'enter'|'open'|'exit'}` (unmount on animationend with
  fallback timeout exitMs+80), `prefetch(loader)` (idle + on-intent), stable loader registry.
- Surfaces: Drawer open = panel translateX(-100%)->0 `--dur` `--ease-out`, scrim 0->.45, first 8 items fade+rise 8px, 15 ms stagger; close = slide out `--dur-exit` `--ease-in`,
  then unmount (RTL mirrored); prefetch on idle and burger pointerdown. Screens: enter translateX(100%)->0, exit slide out, unmount on animationend; prefetch Settings/Folders/NewChat on idle.
  Message menu: open scale .88->1 + fade 180 ms `--ease-pop`, transform-origin at the corner nearest the anchor; reactions pill (`--r-pill`, elev-2) with emoji pop stagger 20 ms;
  action card (`--r-lg`) rows 44 px, 20 px leading icon, Delete in danger colour; close scale .94 + fade `--dur-xs`; role=menu dropped at once on close; mobile light scrim .18.
  Chat-row menu shares the styling. Pin bar: pin switch = old text slides up/fades, new slides in from below (160 ms), index bar moves by transform. Folder tabs: one indicator
  moving by translateX+scaleX, label colour transition, `scrollIntoView({inline:'nearest'})`. Press feedback: scale .98 on :active.

## 2. Fonts
Stack `-apple-system, BlinkMacSystemFont, 'Roboto Flex', 'Segoe UI', Roboto, system-ui, sans-serif` (Apple keeps SF; others get Roboto Flex like Telegram Android/Web).
Roboto Flex variable (OFL-1.1), `wght` axis only (~300-800), two woff2 (latin; cyrillic U+0400-04FF incl. є і ї ґ), `unicode-range`, `font-display: swap`, <= 70 KB each (fallback: static Roboto
400/500/700 subsets). Files in `web-ui/src/styles/fonts/` (hashed into /assets, immutable); add woff2 to the SW precache regex (`sw/buildPlugin.ts`). Ship the OFL licence text. Build subsets with fonttools in the
scratchpad (not a dependency). `font-variant-numeric: tabular-nums` for times/counters.

## 3. Settings (one scroll page, grouped cards, no new routes)
Grey `--surface-2`; cards `--panel` `--r-lg` inset 16 px; section header 13 px uppercase `--text-2` 600; rows 52 px with a 30 px rounded-square icon tile (white 18 px glyph), label, trailing value/chevron/switch,
hairline separators inset past the icon. Groups: Profile card (96 px avatar, inline-editable name, fingerprint subtitle) / Appearance (theme, language) / Chats (folders) / Privacy & Security (app lock, online status,
direct calls, recovery code, safety fingerprint) / Invites / extension slots + Admin / Account (move device, sign out, delete account in red). App version footer. Keep every label, role and dialog flow (tests).

## 4. Wallpapers (preset format unchanged; photo cap raised, see ADR-007)
Telegram-style 4-colour mesh (64x64 canvas, inverse-distance weights, CSS-upscaled); light = pattern ~12% dark on gradient; dark = near-black base, gradient visible through the pattern via
`mask-image` (+ `-webkit-`) ~80% (implemented; see ADR-007). 20 presets: 12 existing ids retuned + `lagoon sunset lavender citrus night rose emerald cosmos`. 6 NEW original doodle tiles 240x240 (chat, space, nature, weather,
geometry, love) as compact SVG path data (<= 3 KB each) in `wallpaper/patterns.ts`. Preset `{id, light:[4], dark:[4], pattern}`. Motion: on each message in the open chat the colour points shift one slot
(`--dur-xl`, rAF tween, no continuous loop); local toggle "Animate background" (localStorage, default on, never on the wire, off under reduced motion). `Layer.tsx` crossfades old/new art (`--dur-slow`).

## 5. Contracts
A Foundation (first): base/layout/components css (move menu/settings/drawer css into `features/messages/menu.css`, `features/settings/settings.css`, `features/chats/drawer.css` with NO visual change), fonts, `ui/motion.ts`,
`ui/Lazy.tsx`, `ui/Icons.tsx` (all new icons, 24 grid, 1.75 stroke, currentColor), `app/Shell.tsx`, ChatList/Drawer, `sw/buildPlugin.ts`, docs. B (after A): menuHost, menu.css, rowMenu, PinBar, FolderTabs. C (after A): settings feature + DirectToggle +
RecoverySettings visuals. D (after A): wallpaper feature + ADR-007 update. B/C/D share no files. Review mandatory for A and D.
Verification: vitest/tsc/lint/build/check:bundle (initial JS <= 200 KB gz (budget)), Playwright for the area, screenshots desktop 1280 + mobile 390, light/dark, one reduced-motion run, no long task > 50 ms during animations.
