# syntax=docker/dockerfile:1

# --- Stage 1: build the Preact single-page app ---
FROM node:24-alpine AS web
# shown in the app menu ("Version v1.7.0 (build id)"); same build argument as the Go stage
ARG VERSION=dev
ENV APP_VERSION=$VERSION
WORKDIR /web
COPY web-ui/package.json web-ui/package-lock.json ./
RUN npm ci
COPY web-ui/ ./
# builds, precompresses (.br/.gz) and fails the image build when the initial JS is over the gzip budget
RUN npm run build && npm run check:bundle

# --- Stage 2: build the static Go binary (embeds the SPA) ---
# Runs natively on the build platform and cross-compiles to the target arch
# (CGO is off, every dependency is pure Go).
FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS build
ARG TARGETOS
ARG TARGETARCH
ARG VERSION=dev
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
# Embed the freshly built SPA (.dockerignore keeps the host's dist out).
COPY --from=web /web/dist ./internal/webui/dist
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" \
    -o /server ./cmd/server
# distroless has no shell: create the data dir here so it is owned by nonroot
# and a fresh named volume inherits that ownership.
RUN mkdir /data

# --- Stage 3: minimal runtime image ---
FROM gcr.io/distroless/static:nonroot
LABEL org.opencontainers.image.title="self-hosted-chat" \
      org.opencontainers.image.description="Self-hosted end-to-end encrypted chat" \
      org.opencontainers.image.source="https://github.com/antlko/self-hosted-chat" \
      org.opencontainers.image.licenses="MIT"
COPY --from=build /server /server
COPY --from=build --chown=65532:65532 /data /data
ENV ADDR=:8080 \
    DATA_DIR=/data
EXPOSE 8080
VOLUME ["/data"]
USER nonroot:nonroot
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["/server", "healthcheck"]
ENTRYPOINT ["/server"]
