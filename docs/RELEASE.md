# Releasing

Images are built and published by GitHub Actions to GHCR when a version tag is pushed. Nothing is published from pull requests or branch pushes.

## The owner name (change it in one pass)

The project ships with the placeholder owner `antlko` (`ghcr.io/antlko/self-hosted-chat`, `github.com/antlko/self-hosted-chat`). GHCR needs the lower-case GitHub user or organisation that owns the repository. Files where it appears (all are rewritten by the script):

| File | What |
|---|---|
| `docker-compose.yml` | `image: ghcr.io/antlko/self-hosted-chat:${APP_TAG:-latest}` |
| `.github/workflows/docker-publish.yml` | `images: ghcr.io/antlko/self-hosted-chat` |
| `Dockerfile` | `org.opencontainers.image.source` label |
| `Makefile` | `make docker` tag |
| `README.md` | badge, clone URLs (three places) |
| `web-ui/src/features/onboarding/links.ts` | the "GitHub" and "host your own server" links on the landing page |
| `docs/RELEASE.md` | this page (examples below) |

```bash
scripts/set-owner.sh <github-owner>      # idempotent; lower-cases the value; prints the files it changed
scripts/set-owner.sh --list              # shows the current owner and every file that carries it
git diff                                  # review, then commit
```

`docs/research/` and `.agent-context/` mention other people's repositories (`antlko/moneyfly`, `antlko/go-e2ee-chat`) and are skipped on purpose. The repository itself must be named `self-hosted-chat`, or change the image name in the same files.

## One-time GitHub setup

1. Push the repository under the chosen owner. Actions are enabled by default.
2. The workflow uses the built-in `GITHUB_TOKEN` with `packages: write`: no secret to create. (The reference project moneyfly uses a personal access token; it is not needed for a package that belongs to the repository's own owner.)
3. After the first publish the package is private. In the repository's *Packages*, open `self-hosted-chat`, *Package settings*, set visibility to **Public** so `docker compose pull` works without login, and link it to the repository.

## Cut a release

```bash
# 1. on the commit you want to release, everything green:
cd backend && gofmt -l . && go vet ./... && TEST_DATABASE_URL=... go test -race -count=1 ./... && cd ..
cd web-ui && npx vitest run && npx tsc --noEmit && npm run lint && npm run build && npm run check:bundle && npm run test:integration && cd ..
scripts/verify-compose.sh                  # redeploy keeps data, backup/restore works (see TESTING.md for the e2e suites)

# 2. tag and push
git tag v1.0.0
git push origin v1.0.0
```

The `Publish Docker image` workflow then builds `linux/amd64` and `linux/arm64` (QEMU + buildx; the Go stage cross-compiles natively), and pushes:

| Tag | Example for `v1.2.3` |
|---|---|
| `v{{version}}` (the git tag itself, via `type=ref,event=tag`) | `v1.2.3` |
| `{{version}}` | `1.2.3` |
| `{{major}}.{{minor}}` | `1.2` |
| `latest` | only for `v*` tag pushes |
| short commit | `sha-1a2b3c4` |

It also attaches an SBOM and max-mode build provenance to the image index and sets the OCI labels (title, description, source, revision, version, created, licenses). `workflow_dispatch` can be used to build a ref by hand (it publishes only the `sha-` tag). Layers are cached in the GitHub Actions cache.

Check what was published:

```bash
docker buildx imagetools inspect ghcr.io/antlko/self-hosted-chat:1.0.0          # platforms, attestations
docker run --rm ghcr.io/antlko/self-hosted-chat:1.0.0 healthcheck || true       # exits non-zero without a server: just proves the binary starts
```

## Upgrading a deployment

`APP_TAG=v1.0.1` in `.env`, then `docker compose pull && docker compose up -d`. Only the app container is replaced; Postgres and the volumes stay (`scripts/verify-compose.sh` step 7 proves it). Roll back by setting the previous `APP_TAG`. Migrations are forward-only: take a `pg_dump` before a release that adds one (see the README).

**Upgrading from a version before the `caddy` compose profile:** Caddy now starts only when `COMPOSE_PROFILES` contains `caddy`. Add `COMPOSE_PROFILES=caddy` (or `caddy,calls` if you used `--profile calls`) to your existing `.env` (the new `.env.example` has it) before the next `docker compose up -d`; without it the app and database start but nothing serves HTTPS. `cloudflared` is pinned to a version tag in `docker-compose.yml` (bump it deliberately when you release; check `docker manifest inspect cloudflare/cloudflared:<tag>`).

## CI (removed)

The `ci.yml` workflow was deleted (flaky WebKit/Chromium e2e shards). Nothing runs on push or pull request; run the checks from "Cut a release" locally before tagging. The text below describes what the removed workflow used to check.

Go (gofmt, vet, staticcheck, `test -race` against a Postgres service), web (tsc, eslint, vitest, build; the bundle budget `npm run check:bundle` also runs inside the Docker build and `make release-check`), engine integration against the real server, Playwright on Chromium, WebKit and two phone profiles, calls with a real coturn (slow: only on a manual run, Actions > CI > Run workflow; do it before a release), compose-file invariants for both entry points (`caddy`, `cloudflare`), the release check (`scripts/verify-compose.sh`, including a Cloudflare-Tunnel-mode run against a stand-in proxy), the Docker build, and an informational dependency audit.
