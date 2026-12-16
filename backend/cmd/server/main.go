// Command server is the self-hosted-chat backend.
//
//	server               run the HTTP server
//	server healthcheck   probe /healthz (used by the Docker HEALTHCHECK; no shell in the image)
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"self-hosted-chat/internal/api"
	"self-hosted-chat/internal/auth"
	"self-hosted-chat/internal/config"
	"self-hosted-chat/internal/db"
	"self-hosted-chat/internal/hub"
	"self-hosted-chat/internal/media"
	"self-hosted-chat/internal/push"
	"self-hosted-chat/internal/server"
	"self-hosted-chat/internal/store"
	"self-hosted-chat/internal/turn"
	"self-hosted-chat/internal/webui"
	"self-hosted-chat/internal/ws"
)

var version = "dev"

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "healthcheck":
			os.Exit(healthcheck())
		case "version":
			fmt.Println(version)
			return
		default:
			fmt.Fprintf(os.Stderr, "unknown command %q\n", os.Args[1])
			os.Exit(2)
		}
	}
	if err := run(); err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	level := map[string]slog.Level{"debug": slog.LevelDebug, "info": slog.LevelInfo, "warn": slog.LevelWarn, "error": slog.LevelError}[cfg.LogLevel]
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level})))

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	if err := os.MkdirAll(cfg.DataDir, 0o750); err != nil {
		return fmt.Errorf("data dir: %w", err)
	}
	pool, err := db.Open(ctx, cfg.DatabaseURL, 60*time.Second)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := db.Migrate(ctx, cfg.DatabaseURL); err != nil {
		return err
	}

	st := store.New(pool)
	env := func(k string) string { return strings.TrimSpace(os.Getenv(k)) }
	publicURL := env("PUBLIC_URL")
	if publicURL == "" && env("DOMAIN") != "" {
		publicURL = "https://" + env("DOMAIN")
	}
	var origins, turnURLs []string
	for _, o := range strings.Split(env("ALLOWED_ORIGINS"), ",") {
		if o = strings.TrimSpace(o); o != "" {
			origins = append(origins, o)
		}
	}
	for _, u := range strings.Split(env("TURN_URLS"), ",") {
		if u = strings.TrimSpace(u); u != "" {
			turnURLs = append(turnURLs, u)
		}
	}
	quotaMB, _ := strconv.Atoi(env("MEDIA_QUOTA_MB"))
	mediaSvc, err := media.New(media.Options{Pool: pool, DataDir: cfg.DataDir, MaxUploadBytes: int64(cfg.MaxUploadMB) << 20, QuotaBytes: int64(quotaMB) << 20,
		MaxBigUploadBytes: int64(cfg.MaxBigUploadMB) << 20, BigDailyBytes: int64(cfg.BigDailyMB) << 20,
		BigTTL: time.Duration(cfg.BigTTLHours) * time.Hour, BigMinFreeBytes: int64(cfg.BigMinFreeMB) << 20})
	if err != nil {
		return fmt.Errorf("media: %w", err)
	}
	vapid, err := push.LoadOrCreateVAPID(ctx, pool)
	if err != nil {
		return fmt.Errorf("push: %w", err)
	}
	// JWT `sub`: VAPID_SUBJECT (mailto: or https: contact) if set, else the public URL (no personal data by default).
	vapid.Subject = env("VAPID_SUBJECT")
	if vapid.Subject == "" {
		vapid.Subject = publicURL
	}
	if env("PUSH_TEST_ALLOW_PRIVATE_TARGETS") == "1" {
		slog.Warn("PUSH_TEST_ALLOW_PRIVATE_TARGETS is set: the push SSRF guard is DISABLED (tests only, never in production)")
	}
	liveHub := hub.New()
	liveHub.CallStale = 35 * time.Second // a socket silent that long (client pings every 25 s) does not stop the call push
	pushSvc := push.New(ctx, push.Options{Pool: pool, Hub: liveHub, VAPID: vapid, AllowPrivateTargets: env("PUSH_TEST_ALLOW_PRIVATE_TARGETS") == "1"})
	liveHub.OnOffline = pushSvc.HubHook
	var cloudflare turn.Minter
	if cfg.CloudflareTurn() {
		cloudflare = turn.NewCloudflare(cfg.CloudflareTurnKeyID, cfg.CloudflareTurnKeySecret.Reveal(), cfg.CloudflareTurnTTL)
		slog.Info("calls: Cloudflare managed TURN (relay)", "ttl_seconds", cfg.CloudflareTurnTTL)
		if env("TURN_SECRET") != "" || len(cfg.StunURLs) > 0 {
			slog.Warn("CLOUDFLARE_TURN_* is set: it takes precedence, TURN_SECRET and STUN_URLS are ignored (clear them to silence this)")
		}
	}
	apiSrv := api.New(api.Config{
		Media:               mediaSvc,
		Push:                pushSvc,
		Store:               st,
		Hub:                 liveHub,
		Auth:                &auth.Service{Store: st, InsecureCookie: env("INSECURE_COOKIES") == "true", ExtraOrigins: origins},
		RegistrationDefault: cfg.RegistrationMode,
		Version:             version,
		MaxUsers:            cfg.MaxUsers,
		WS:                  ws.Options{Build: webui.BuildID(webui.FS()), SendBytesPerHour: cfg.SendMBPerHour << 20, SendBytesBurst: cfg.SendBurstMB << 20},
		SetupTokenEnv:       env("ADMIN_SETUP_TOKEN"),
		PublicURL:           publicURL,
		TurnSecret:          env("TURN_SECRET"),
		TurnURLs:            turnURLs,
		StunURLs:            cfg.StunURLs,
		Cloudflare:          cloudflare,
		TrustProxy:          trustProxy(env("TRUST_PROXY")),
		TrustCFConnectingIP: strings.EqualFold(env("TRUST_CF_CONNECTING_IP"), "true"),
	})
	if err := apiSrv.Bootstrap(ctx); err != nil {
		return fmt.Errorf("bootstrap: %w", err)
	}
	go st.RunRetention(ctx, cfg.MessageRetentionDays, time.Hour)
	go mediaSvc.Run(ctx, cfg.MessageRetentionDays, time.Hour)

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           server.NewWith(pool, webui.FS(), webui.Options{ForceUpdate: cfg.ForceUpdate}, apiSrv.Mount),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	errc := make(chan error, 1)
	go func() { errc <- srv.ListenAndServe() }()
	slog.Info("force update", "enabled", cfg.ForceUpdate, "web_build", webui.BuildID(webui.FS()))
	slog.Info("listening", "addr", cfg.Addr, "version", version)

	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	slog.Info("shutting down")
	sctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := srv.Shutdown(sctx); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func healthcheck() int {
	addr := os.Getenv("ADDR")
	if strings.TrimSpace(addr) == "" {
		addr = ":8080"
	}
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		fmt.Fprintln(os.Stderr, "bad ADDR:", err)
		return 1
	}
	c := &http.Client{Timeout: 3 * time.Second}
	resp, err := c.Get("http://127.0.0.1:" + port + "/healthz")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fmt.Fprintln(os.Stderr, "unhealthy:", resp.Status)
		return 1
	}
	return 0
}

// trustProxy maps TRUST_PROXY: "true"/"false" force; anything else = auto (nil).
func trustProxy(v string) *bool {
	switch strings.ToLower(v) {
	case "true":
		t := true
		return &t
	case "false":
		f := false
		return &f
	}
	return nil
}
