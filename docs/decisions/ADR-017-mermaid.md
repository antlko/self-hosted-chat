# ADR-017: Mermaid diagrams in articles (2026-12-19)

Status: implemented (owner request). One new dependency, `mermaid` (^13), approved by the owner; no server, schema or wire change.

## Decisions
- **What.** A fenced block with the language `mermaid` in article Markdown (ADR-015) is drawn as a diagram. Hook: the code-block case of `features/article/md/render.tsx` (`MermaidBlock`). The parser is unchanged (the language is already a sanitised token).
- **Lazy, never in the initial bundle.** `await import('mermaid')` only when a diagram is about to be drawn (`mermaidRender.ts`). The library splits into about 200 generically named chunks (about 1 MB gzip in total, loaded per diagram type); the initial JS stays far below the 200 KB budget (`npm run check:bundle`). `swPlugin` (`sw/buildPlugin.ts`, `mermaidChunks`) walks the chunk graph and keeps every chunk reachable only through a mermaid module out of the service-worker precache (cached on first use); shared code stays precached.
- **CSP stays as is** (`script-src 'self'`, `style-src 'self'`, `require-trusted-types-for 'script'`). `mermaid.render` runs with `securityLevel: 'strict'`, `htmlLabels: false`, `startOnLoad: false`; the returned SVG text is wrapped in a `Blob` (`image/svg+xml`) and shown through an image element with a `blob:` address. An SVG used as an image runs no script and requests nothing, and the page's `style-src` does not apply to it. Checked in Chromium under the exact production CSP: no CSP or Trusted Types violation (mermaid's own DOM work does not trip Trusted Types). The source rule test (`fuzz.test.tsx`) bans `<img` in the article feature code; `MermaidBlock.tsx` is the single exception and must not carry an http(s) address.
- **Limits and failure.** Source up to 4 KB; renders run one at a time (a queue; mermaid keeps global state); the last 20 SVGs are cached per theme; the object URL is revoked on unmount. Any error (or an oversized source) shows a short label and the ordinary code block.
- **Theme.** `dark` or `default` mermaid theme from the app theme kind (`system` follows the OS); a theme change redraws.
- **Where.** The Reader and the editor preview draw the diagram. The article card in a chat (`.ab-prev`) shows a light "Diagram" placeholder: no library load for a list of messages.
- **Display mode (local preference `md-mermaid`, localStorage, default `diagram`, never sent).** Settings > Chats > "Diagrams in articles": `code` (ordinary code block, the library is not loaded), `both` (diagram, then the source), `diagram` (diagram only, with a "Show source" toggle on each block). Strings in `features/article/mermaidStrings.ts` (en, ru, uk).

## Not done
- Click to zoom (the figure scrolls horizontally when wider than the column).
- Rendering inside ordinary chat messages: messages carry no Markdown, only articles do.
