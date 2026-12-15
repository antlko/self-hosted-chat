# CLAUDE.md

Self-hosted end-to-end encrypted chat (Telegram-like PWA). Go backend + Preact/TypeScript SPA + Postgres, shipped as one Docker image
and a single `docker-compose.yml`. All planned stages (S1-S9) are built; the repository is in release/maintenance mode.

Design source of truth: `docs/ARCHITECTURE.md`. Do not redesign; if the code and the document disagree, stop and ask.
Work-in-progress context (if present): `.agent-context/CURRENT.md`.

## Topic map (where to look)
| Topic | Read |
|---|---|
| Stack, data model, protocol overview, security checklist, staged plan | `docs/ARCHITECTURE.md` |
| Crypto protocol, wire formats, test vectors (`PROTOCOL-vectors.json`) | `docs/PROTOCOL.md` |
| REST + WebSocket API, auth, rate limits, retention, env | `docs/BACKEND.md` |
| Client engine (headless), events, trust, **public facade for features (section 15)** | `docs/CLIENT-ENGINE.md` |
| UI rules, layout, virtual list decision, i18n, extension slots | `docs/UX.md` |
| Photos, files, voice, purge rules | `docs/MEDIA.md` |
| Search index (encrypted LSM), measurements | `docs/SEARCH.md`, `docs/decisions/ADR-002-search.md` |
| Calls, coturn, firewall, TURN over 443 | `docs/CALLS.md` |
| Direct (peer-to-peer) file transfer | `docs/TRANSFER.md`, `docs/decisions/ADR-012-direct-transfer-big-files.md` |
| Service worker, offline shell, Web Push, honest limits | `docs/PUSH.md` |
| Local store decision | `docs/decisions/ADR-001-local-store.md` |
| Threat model, metadata, operator checklist, reporting | `docs/SECURITY.md` |
| What is tested how, flaky-test log, measured numbers | `docs/TESTING.md` |
| Releasing, GHCR owner placeholder, CI jobs | `docs/RELEASE.md` |
| Research notes | `docs/research/` |

## Layout
- `backend/` Go module `self-hosted-chat`. `cmd/server` (also `server healthcheck`), `cmd/loadgen`.
  `internal/{config,db,server,webui,store,auth,api,ws,hub,media,push,turn,ratelimit,admin,e2eref}`.
- `backend/internal/db/migrations/` embedded goose SQL, applied at startup (S3: 0002-0009, S5: 0010-0019, S7: 0020-0029, S8: 0030).
- `backend/internal/webui/dist/` embedded SPA; filled by `make build` / the Dockerfile, git-ignored.
- `web-ui/` Preact + TypeScript + Vite. `src/{crypto,engine,session,store,sync,api,search,media,calls,pwa,sw,ui,app,features,i18n}`,
  `e2e/` (Playwright), `scripts/` (bundle budget, search bench).
- `deploy/` Caddyfile, coturn template + entrypoint + `test-coturn.sh`. `scripts/` release checks (`verify-compose.sh`, `check-compose.mjs`, `set-owner.sh`).
- `Dockerfile`, `docker-compose.yml`, `.env.example`, `.github/workflows/{ci,docker-publish}.yml` at the root.

## Commands
- `make dev`, `make build`, `make test`, `make lint`, `make docker VERSION=local`, `make up`, `make down`.
- Backend: `cd backend && gofmt -l . && go vet ./... && TEST_DATABASE_URL=postgres://u:p@localhost:5432/postgres?sslmode=disable go test -race -count=1 ./...`
  (DB tests skip when the variable is unset; CI sets it).
- Web: `cd web-ui && npx vitest run && npx tsc --noEmit && npm run lint && npm run build && npm run check:bundle`.
- Engine vs real server: `npm run test:integration`. Browsers: `E2E_NO_PERF=1 npx playwright test` (calls: `-c playwright.calls.config.ts`).
- Fast inner loop (NOT the gate): `scripts/fast-check.sh` / `make fast` (changed Go packages, vitest related, eslint changed, incremental tsc),
  `npm run e2e:fast -- e2e/<spec>` (chromium, cached builds, persistent dev Postgres on :54329 via `scripts/dev-pg.sh`). See `docs/TESTING.md` "Fast loop for agents".
- Release check: `scripts/verify-compose.sh` (own throwaway names and test-prefixed volumes; never touches `chat_*`).

## Rules
- NEVER `docker compose down -v` or delete the named volumes (`chat_pgdata`, `chat_media`, ...): user data. `make down` has no `-v`.
- Server is blind: no plaintext, names, titles or keys ever reach it. No third-party CDN/fonts/analytics.
- Security headers live in `backend/internal/server` (CSP from ARCHITECTURE.md section 5); keep them on every response.
- No `dangerouslySetInnerHTML` (eslint-enforced). Features use the public `Engine` methods, never `engine.internals`
  (eslint rule + `engine/internals-usage.test.ts`; the legacy allowlist is `features/calls/host.ts` only).
- Stdlib `net/http` ServeMux; hand-written SQL; no ORM. Add dependencies only if ARCHITECTURE.md names them.
- Tests proportional to risk; never weaken, skip or retry a test to get green; waits are condition-based.
- Initial JS stays <= 200 KB gzip (raised from 110 on 2026-12-09 by the owner; still lazy-load anything big) (`npm run check:bundle`).
- Do not commit or push unless asked. The GHCR owner is the placeholder `antlko`; change it everywhere with `scripts/set-owner.sh <owner>`.
