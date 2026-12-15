.PHONY: dev build test lint e2e verify release-check docker up down fast fast-pg-stop

VERSION ?= dev
DIST := backend/internal/webui/dist

# Run Vite (hot reload, proxies /api to :8080) and the Go server side by side.
# Needs Postgres: DATABASE_URL=postgres://... make dev
dev:
	cd web-ui && npm ci && (npm run dev & cd ../backend && DATA_DIR=$${DATA_DIR:-./.data} go run ./cmd/server; kill 0)

# Build the SPA, embed it, build the binary into bin/server.
# `npm run build` also writes the precompressed .br/.gz copies the server serves. $(DIST) is emptied first (keeping .gitkeep) so a
# stale index.html.br from an earlier build can never outlive a changed index.html.
build:
	cd web-ui && npm ci && APP_VERSION=$(VERSION) npm run build
	mkdir -p $(DIST)
	find $(DIST) -mindepth 1 ! -name .gitkeep -delete
	cp -R web-ui/dist/. $(DIST)/
	cd backend && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=$(VERSION)" -o ../bin/server ./cmd/server

# Set TEST_DATABASE_URL (postgres://user:pass@host:5432/postgres) to run the migration test.
test:
	cd backend && go vet ./... && go test -race ./...
	cd web-ui && npm test

lint:
	cd backend && test -z "$$(gofmt -l .)" && go vet ./...
	cd web-ui && npm run lint && npx tsc --noEmit

# Browser e2e (Chromium, WebKit, phone profiles) against a real stack; needs docker + Go. Skips the timing-sensitive perf spec.
e2e:
	cd web-ui && npm ci && npx playwright install chromium webkit && E2E_NO_PERF=1 npx playwright test

# Release check: redeploy keeps the data, backup/restore works. Own throwaway names and test-prefixed volumes.
verify:
	scripts/verify-compose.sh

# Initial-JS budget (200 KB gzip, web-ui/scripts/check-bundle.mjs). The Docker build runs it too; CI does not run it separately.
release-check:
	cd web-ui && npm run build && npm run check:bundle

docker:
	docker build --build-arg VERSION=$(VERSION) -t ghcr.io/antlko/self-hosted-chat:$(VERSION) .

up:
	docker compose up -d

# Deliberately no -v: volumes (database, media) must survive.
down:
	docker compose down

# Inner loop for agents: tests only for what changed (git diff). NOT the gate; see docs/TESTING.md "Fast loop for agents".
fast:
	scripts/fast-check.sh

# Stop the long-lived dev Postgres used by the fast loop (container chat-devtest-pg, port 54329; never touches chat_* data).
fast-pg-stop:
	scripts/dev-pg.sh stop
