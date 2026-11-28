# Third-party software

This project is MIT licensed ([LICENSE](LICENSE)). It bundles or links the components below. Versions are the ones locked in `web-ui/package-lock.json` and `backend/go.mod` / `go.sum` when this file was written; licences were checked by reading the `LICENSE` file of each package (npm: `web-ui/node_modules`, Go: the module cache) or, where a package ships no licence file, the `license` field of its `package.json` (marked below). No third-party code is loaded at run time from any other origin.

## Web client (shipped in the browser bundle)

| Package | Version | Licence | Used for | Checked from |
|---|---|---|---|---|
| [preact](https://github.com/preactjs/preact) | 11.2.0 | MIT | UI | `LICENSE` |
| [@preact/signals](https://github.com/preactjs/signals) | 2.11.4 | MIT | state | `LICENSE` |
| @preact/signals-core | 1.14.5 | MIT | (dependency of the above) | `LICENSE` |
| [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) | 2.0.4 | MIT | invite QR codes | `package.json` only (no licence file in the package) |
| [opus-decoder](https://github.com/eshaz/wasm-audio-decoders) | 0.7.12 | MIT | Opus voice playback fallback (WebAssembly build of [libopus](https://github.com/xiph/opus), a BSD-3-Clause project) | `package.json` only (no licence file in the package; the libopus licence is upstream's, not read here) |
| @wasm-audio-decoders/common | 9.0.7 | MIT | (dependency of opus-decoder) | `package.json` only |
| simple-yenc | 1.0.4 | MIT | (dependency of the above) | `package.json` only |
| @eshaz/web-worker | 1.2.2 | Apache-2.0 | (dependency of the above) | `package.json` only |

Development tools (Vite, TypeScript, Vitest, Playwright, ESLint and their dependencies) are not shipped and are not listed.

## Server (compiled into the Go binary)

| Module | Version | Licence | Used for |
|---|---|---|---|
| github.com/coder/websocket | v1.8.15 | ISC | WebSocket |
| github.com/jackc/pgx/v5 | v5.13.0 | MIT | PostgreSQL driver |
| github.com/pressly/goose/v3 | v3.30.2 | MIT | database migrations |
| golang.org/x/time | v0.14.0 | BSD-3-Clause | rate limiting |
| github.com/jackc/pgpassfile | v1.0.0 | MIT | (pgx) |
| github.com/jackc/pgservicefile | 2024-06 | MIT | (pgx; licence file not checked) |
| github.com/jackc/puddle/v2 | v2.2.3 | MIT | (pgx) |
| github.com/mfridman/interpolate | v0.2.0 | MIT | (goose) |
| go.uber.org/multierr | v1.11.0 | MIT | (goose) |
| golang.org/x/sync | v0.25.0 | BSD-3-Clause | (pgx, goose) |
| golang.org/x/text | v0.44.0 | BSD-3-Clause | (pgx) |

## Containers (run next to the app, not part of it)

PostgreSQL 17 (PostgreSQL licence), Caddy 2 (Apache-2.0), coturn (BSD-3-Clause), cloudflared (Apache-2.0; only with the optional `cloudflare` profile). Their images are pulled from their publishers; their licences are those of the upstream projects.
