.PHONY: dev build test lint e2e verify docker up down

VERSION ?= dev
DIST := backend/internal/webui/dist

# Run Vite (hot reload, proxies /api to :8080) and the Go server side by side.
# Needs Postgres: DATABASE_URL=postgres://... make dev
dev:
	cd web-ui && npm ci && (npm run dev & cd ../backend && DATA_DIR=$${DATA_DIR:-./.data} go run ./cmd/server; kill 0)

# Build the SPA, embed it, build the binary into bin/server.
# Stale hashed files from earlier builds may linger in $(DIST); they are git-ignored and harmless.
build:
	cd web-ui && npm ci && APP_VERSION=$(VERSION) npm run build
	mkdir -p $(DIST)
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

docker:
	docker build --build-arg VERSION=$(VERSION) -t ghcr.io/antlko/self-hosted-chat:$(VERSION) .

up:
	docker compose up -d

# Deliberately no -v: volumes (database, media) must survive.
down:
	docker compose down
