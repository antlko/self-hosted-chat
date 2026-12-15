# Perf survey for weak devices (2026-12-14, researcher; code-reading only, NO device measurements)
Status of each item is tracked in .agent-context/CURRENT.md. Sizes unverified unless noted.
1. Lazy loaders are inline arrows (ChatView.tsx ~78,109,111; MessageList.tsx ~360; App.tsx 29-43; ui/Lazy.tsx keys on identity) -> chunk cache misses, null frame on every mount. Hoist to module constants.
2. First render awaits finishPendingWipe+initPrefs (main.tsx 15-19); ru/uk dictionary is a dynamic import (i18n/index.ts) -> network trip before first paint.
3. Decrypt/catch-up runs on the main thread (engine.ts:124 inlineDecryptBackend; sync/decrypt.ts runDecryptJob is a pure seam). ARCHITECTURE.md:107 "Worker batches" is doc drift. Big refactor.
4. Search indexing starts 1.2 s after boot (features/search/index.ts 25-28).
5. Boot decrypts all chats/contacts (store/sealed.ts 133-164); scales with chat count.
6. SW precaches every lazy chunk/CSS/font on install (sw/buildPlugin.ts); docs/PUSH.md:4 drift.
7. Photos: no display-size variant (PhotoBubble.tsx:18). 8. Chat list not virtualized (ChatList.tsx:86). 9. Wallpaper blur = live CSS filter (Layer.tsx:31). 10. backdrop-filter on menus (base.css:161, menu.css:38).
11-13 minor (FLIP reads, will-change on folder indicator, fonts). 14 caching already done. 15 PBKDF2 1M iterations: DO NOT lower (security). 17 virtua unused devDependency.
Next: measure on throttled Lighthouse / real device before items 3,7,9.
