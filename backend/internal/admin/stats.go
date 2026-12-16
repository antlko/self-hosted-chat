package admin

import (
	"context"
	"net/http"
	"os"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"self-hosted-chat/internal/metrics"
	"self-hosted-chat/internal/store"
)

// heavyTTL is how long the database-backed numbers (sizes, counts) and the disk usage are reused: the dashboard polls every 5 s.
const heavyTTL = 45 * time.Second

type heavy struct {
	DB struct {
		SizeBytes int64 `json:"sizeBytes"`
		PoolInUse int32 `json:"poolInUse"`
		PoolTotal int32 `json:"poolTotal"`
		PoolMax   int32 `json:"poolMax"`
		PingMs    int64 `json:"pingMs"`
	} `json:"db"`
	Storage struct {
		MediaBytes int64 `json:"mediaBytes"`
		MediaFiles int64 `json:"mediaFiles"`
		BigFiles   int64 `json:"bigFiles"`
		DiskTotal  int64 `json:"diskTotal"`
		DiskFree   int64 `json:"diskFree"`
	} `json:"storage"`
	Users struct {
		Total       int64 `json:"total"`
		Active      int64 `json:"active"`
		Disabled    int64 `json:"disabled"`
		Deleted     int64 `json:"deleted"`
		Admins      int64 `json:"admins"`
		SeenToday   int64 `json:"seenToday"`
		SeenWeek    int64 `json:"seenWeek"`
		NewWeek     int64 `json:"newWeek"`
		Chats       int64 `json:"chats"`
		Messages    int64 `json:"messagesStored"`
		Sessions    int64 `json:"sessions"`
		PushSubs    int64 `json:"pushSubscriptions"`
		Queued      int64 `json:"queuedToDevice"`
		InvitesReg  int64 `json:"invitesRegistration"`
		InvitesChat int64 `json:"invitesChat"`
	} `json:"counts"`
	At time.Time `json:"at"`
}

type statsCache struct {
	mu   sync.Mutex
	at   time.Time
	data heavy
}

func (c *statsCache) get(ctx context.Context, d Deps) heavy {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.at.IsZero() && time.Since(c.at) < heavyTTL {
		return c.data
	}
	var h heavy
	h.At = time.Now()
	pool := d.Store.Pool
	qctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	t0 := time.Now()
	if pool.Ping(qctx) == nil {
		h.DB.PingMs = time.Since(t0).Milliseconds()
	}
	st := pool.Stat()
	h.DB.PoolInUse, h.DB.PoolTotal, h.DB.PoolMax = st.AcquiredConns(), st.TotalConns(), st.MaxConns()
	one := func(dst *int64, sql string) { _ = pool.QueryRow(qctx, sql).Scan(dst) } // a failing query leaves 0: the dashboard still loads
	one(&h.DB.SizeBytes, `SELECT pg_database_size(current_database())`)
	one(&h.Storage.MediaBytes, `SELECT COALESCE(sum(size),0) FROM media WHERE complete AND NOT expired`)
	one(&h.Storage.MediaFiles, `SELECT count(*) FROM media WHERE complete AND NOT expired`)
	one(&h.Storage.BigFiles, `SELECT count(*) FROM media WHERE complete AND NOT expired AND big`)
	u := &h.Users
	one(&u.Total, `SELECT count(*) FROM users`)
	one(&u.Disabled, `SELECT count(*) FROM users WHERE disabled_at IS NOT NULL AND deleted_at IS NULL`)
	one(&u.Deleted, `SELECT count(*) FROM users WHERE deleted_at IS NOT NULL`)
	one(&u.Admins, `SELECT count(*) FROM users WHERE role='admin' AND disabled_at IS NULL`)
	u.Active = u.Total - u.Disabled - u.Deleted
	one(&u.SeenToday, `SELECT count(*) FROM devices d JOIN users x ON x.id=d.user_id WHERE x.disabled_at IS NULL AND d.last_seen_day >= current_date`)
	one(&u.SeenWeek, `SELECT count(*) FROM devices d JOIN users x ON x.id=d.user_id WHERE x.disabled_at IS NULL AND d.last_seen_day >= current_date - 6`)
	one(&u.NewWeek, `SELECT count(*) FROM users WHERE created_at > now() - interval '7 days'`)
	one(&u.Chats, `SELECT count(*) FROM chats`)
	one(&u.Messages, `SELECT count(*) FROM messages`)
	one(&u.Sessions, `SELECT count(*) FROM sessions WHERE expires_at > now()`)
	one(&u.PushSubs, `SELECT count(*) FROM push_subscriptions`)
	one(&u.Queued, `SELECT count(*) FROM device_messages`)
	one(&u.InvitesReg, `SELECT count(*) FROM invites WHERE kind='registration' AND revoked_at IS NULL AND expires_at > now() AND uses < max_uses`)
	one(&u.InvitesChat, `SELECT count(*) FROM invites WHERE kind='chat' AND revoked_at IS NULL AND expires_at > now() AND uses < max_uses`)
	if d.DataDir != "" {
		var fs syscall.Statfs_t
		if syscall.Statfs(d.DataDir, &fs) == nil {
			h.Storage.DiskTotal = int64(uint64(fs.Blocks) * uint64(fs.Bsize))
			h.Storage.DiskFree = int64(uint64(fs.Bavail) * uint64(fs.Bsize))
		}
	}
	if qctx.Err() == nil { // a cancelled or timed-out round would cache zeros for 45 s
		c.at, c.data = time.Now(), h
	}
	return h
}

// readKB reads one "Key:  123 kB" line of a /proc file (linux only; ok=false elsewhere).
func readKB(path, key string) (int64, bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0, false
	}
	for _, ln := range strings.Split(string(b), "\n") {
		if rest, ok := strings.CutPrefix(ln, key+":"); ok {
			f := strings.Fields(rest)
			if len(f) > 0 {
				if n, err := strconv.ParseInt(f[0], 10, 64); err == nil {
					return n << 10, true
				}
			}
		}
	}
	return 0, false
}

func loadAvg() []float64 {
	b, err := os.ReadFile("/proc/loadavg")
	if err != nil {
		return nil
	}
	f := strings.Fields(string(b))
	if len(f) < 3 {
		return nil
	}
	out := make([]float64, 0, 3)
	for _, s := range f[:3] {
		v, err := strconv.ParseFloat(s, 64)
		if err != nil {
			return nil
		}
		out = append(out, v)
	}
	return out
}

func version(d Deps) string {
	if d.Version != "" {
		return d.Version
	}
	if bi, ok := debug.ReadBuildInfo(); ok && bi.Main.Version != "" && bi.Main.Version != "(devel)" {
		return bi.Main.Version
	}
	return "dev"
}

// mountStats registers GET /api/admin/stats: aggregate numbers only (no user ids, names, titles or content).
func mountStats(mux *http.ServeMux, d Deps, adm func(func(http.ResponseWriter, *http.Request, store.Principal)) http.Handler) {
	online := func() int { n, _ := d.Hub.Connections(); return n }
	metrics.Start(online)
	var cache statsCache
	mux.Handle("GET /api/admin/stats", adm(func(w http.ResponseWriter, r *http.Request, _ store.Principal) {
		h := cache.get(r.Context(), d)
		conns, users := d.Hub.Connections()
		var ms runtime.MemStats
		runtime.ReadMemStats(&ms)
		minutes, hours, rates := metrics.S.View()
		rss, hasRSS := readKB("/proc/self/status", "VmRSS")
		proc := map[string]any{"heapBytes": ms.HeapAlloc, "sysBytes": ms.Sys, "goroutines": runtime.NumGoroutine(),
			"cpuPct": metrics.S.LastCPU(), "gcCount": ms.NumGC}
		if hasRSS {
			proc["rssBytes"] = rss
		}
		host := map[string]any{"cpus": runtime.NumCPU(), "load": loadAvg()}
		if tot, ok := readKB("/proc/meminfo", "MemTotal"); ok {
			host["memTotal"] = tot
			if av, ok := readKB("/proc/meminfo", "MemAvailable"); ok {
				host["memAvailable"] = av
			}
		}
		ret := metrics.Retention()
		retention := map[string]any{"lastRunAt": nil}
		if !ret.At.IsZero() {
			retention = map[string]any{"lastRunAt": ret.At, "ok": ret.OK, "messages": ret.Messages, "chats": ret.Chats}
		}
		mode := d.CallMode
		if mode == "" {
			mode = "none"
		}
		d.JSON(w, http.StatusOK, map[string]any{
			"now":       time.Now(),
			"startedAt": metrics.Started,
			"uptimeSec": int64(time.Since(metrics.Started).Seconds()),
			"build":     map[string]any{"version": version(d), "web": d.WebBuild, "go": runtime.Version(), "os": runtime.GOOS, "arch": runtime.GOARCH},
			"process":   proc,
			"host":      host,
			"db":        h.DB,
			"storage":   h.Storage,
			"counts":    h.Users,
			"cachedAt":  h.At,
			"online":    map[string]int{"connections": conns, "users": users},
			"traffic":   metrics.C.Snapshot(),
			"rates":     rates,
			"retention": retention,
			"calls":     map[string]string{"mode": mode},
			"series":    map[string]any{"minutes": minutes, "hours": hours},
		})
	}))
}
