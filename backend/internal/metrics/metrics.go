// Package metrics keeps cheap, in-memory, aggregate-only operator counters for the admin dashboard (GET /api/admin/stats).
// The server is blind: nothing here is per user, per chat or content; only totals and byte counts. Everything resets on restart.
package metrics

import (
	"io"
	"net/http"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// Counters are monotonic totals since process start.
type Counters struct {
	Requests      atomic.Int64 // REST requests under /api/
	Resp2xx       atomic.Int64
	Resp4xx       atomic.Int64
	Resp5xx       atomic.Int64
	HTTPBytesIn   atomic.Int64 // request bodies actually read
	HTTPBytesOut  atomic.Int64 // response bodies written
	RateLimited   atomic.Int64 // 429 answers (REST) plus rate_limited WebSocket frames
	FailedLogins  atomic.Int64 // 401/403 on POST /api/auth/login
	Registrations atomic.Int64 // 201 on POST /api/register
	Messages      atomic.Int64 // chat messages accepted and relayed (not duplicates)
	DMs           atomic.Int64 // to-device messages relayed
	WSConnects    atomic.Int64
	WSBytesIn     atomic.Int64
	WSBytesOut    atomic.Int64
}

// C is the process-wide instance.
var C Counters

// Totals is a plain snapshot of Counters.
type Totals struct {
	Requests      int64 `json:"requests"`
	Resp2xx       int64 `json:"resp2xx"`
	Resp4xx       int64 `json:"resp4xx"`
	Resp5xx       int64 `json:"resp5xx"`
	HTTPBytesIn   int64 `json:"httpBytesIn"`
	HTTPBytesOut  int64 `json:"httpBytesOut"`
	RateLimited   int64 `json:"rateLimited"`
	FailedLogins  int64 `json:"failedLogins"`
	Registrations int64 `json:"registrations"`
	Messages      int64 `json:"messages"`
	DMs           int64 `json:"dms"`
	WSConnects    int64 `json:"wsConnects"`
	WSBytesIn     int64 `json:"wsBytesIn"`
	WSBytesOut    int64 `json:"wsBytesOut"`
}

// Snapshot reads every counter.
func (c *Counters) Snapshot() Totals {
	return Totals{c.Requests.Load(), c.Resp2xx.Load(), c.Resp4xx.Load(), c.Resp5xx.Load(), c.HTTPBytesIn.Load(), c.HTTPBytesOut.Load(),
		c.RateLimited.Load(), c.FailedLogins.Load(), c.Registrations.Load(), c.Messages.Load(), c.DMs.Load(), c.WSConnects.Load(),
		c.WSBytesIn.Load(), c.WSBytesOut.Load()}
}

func (a Totals) sub(b Totals) Totals {
	return Totals{a.Requests - b.Requests, a.Resp2xx - b.Resp2xx, a.Resp4xx - b.Resp4xx, a.Resp5xx - b.Resp5xx, a.HTTPBytesIn - b.HTTPBytesIn,
		a.HTTPBytesOut - b.HTTPBytesOut, a.RateLimited - b.RateLimited, a.FailedLogins - b.FailedLogins, a.Registrations - b.Registrations,
		a.Messages - b.Messages, a.DMs - b.DMs, a.WSConnects - b.WSConnects, a.WSBytesIn - b.WSBytesIn, a.WSBytesOut - b.WSBytesOut}
}

func (a *Totals) add(b Totals) {
	*a = Totals{a.Requests + b.Requests, a.Resp2xx + b.Resp2xx, a.Resp4xx + b.Resp4xx, a.Resp5xx + b.Resp5xx, a.HTTPBytesIn + b.HTTPBytesIn,
		a.HTTPBytesOut + b.HTTPBytesOut, a.RateLimited + b.RateLimited, a.FailedLogins + b.FailedLogins, a.Registrations + b.Registrations,
		a.Messages + b.Messages, a.DMs + b.DMs, a.WSConnects + b.WSConnects, a.WSBytesIn + b.WSBytesIn, a.WSBytesOut + b.WSBytesOut}
}

// Sample is one point of a series: counter deltas over its interval plus gauges at its end (hour buckets: max of the gauges).
type Sample struct {
	T          int64   `json:"t"` // unix seconds (bucket end for minutes, bucket start for hours)
	D          Totals  `json:"d"`
	Online     int     `json:"online"`
	HeapBytes  uint64  `json:"heapBytes"`
	CPUPct     float64 `json:"cpuPct"` // process CPU, percent of one core
	Goroutines int     `json:"goroutines"`
}

const (
	minutesKept = 60
	hoursKept   = 24
)

// Series holds the ring buffers: the last 60 one-minute samples and the last 24 hourly buckets.
type Series struct {
	mu      sync.Mutex
	minutes []Sample
	hours   []Sample
	prev    Totals
	prevCPU time.Duration
	prevAt  time.Time
	started bool
}

// S is the process-wide series.
var S = &Series{}

var (
	startOnce sync.Once
	// Started is the process start (first import) time.
	Started = time.Now()
)

// Start launches the once-a-minute sampler (idempotent; lives as long as the process). online reports current WebSocket connections.
func Start(online func() int) {
	startOnce.Do(func() {
		S.Sample(time.Now(), online)
		go func() {
			t := time.NewTicker(time.Minute)
			defer t.Stop()
			for now := range t.C {
				S.Sample(now, online)
			}
		}()
	})
}

// CPUTime is the process user+system CPU time.
func CPUTime() time.Duration {
	var ru syscall.Rusage
	if syscall.Getrusage(syscall.RUSAGE_SELF, &ru) != nil {
		return 0
	}
	return time.Duration(ru.Utime.Sec)*time.Second + time.Duration(ru.Utime.Usec)*time.Microsecond +
		time.Duration(ru.Stime.Sec)*time.Second + time.Duration(ru.Stime.Usec)*time.Microsecond
}

// Sample records one point (the ticker calls it; tests call it directly).
func (s *Series) Sample(now time.Time, online func() int) {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	cur, cpu := C.Snapshot(), CPUTime()
	s.mu.Lock()
	defer s.mu.Unlock()
	smp := Sample{T: now.Unix(), D: cur.sub(s.prev), HeapBytes: ms.HeapAlloc, Goroutines: runtime.NumGoroutine()}
	if online != nil {
		smp.Online = online()
	}
	if !s.started {
		smp.D = Totals{} // the first sample only sets the baseline
	} else {
		if dt := now.Sub(s.prevAt); dt > 0 {
			smp.CPUPct = float64(cpu-s.prevCPU) / float64(dt) * 100
		}
	}
	s.prev, s.prevCPU, s.prevAt, s.started = cur, cpu, now, true
	s.minutes = append(s.minutes, smp)
	if len(s.minutes) > minutesKept {
		s.minutes = s.minutes[len(s.minutes)-minutesKept:]
	}
	hour := now.Truncate(time.Hour).Unix()
	if n := len(s.hours); n > 0 && s.hours[n-1].T == hour {
		h := &s.hours[n-1]
		h.D.add(smp.D)
		h.Online, h.HeapBytes, h.Goroutines = max(h.Online, smp.Online), max(h.HeapBytes, smp.HeapBytes), max(h.Goroutines, smp.Goroutines)
		h.CPUPct = max(h.CPUPct, smp.CPUPct)
	} else {
		smp.T = hour
		s.hours = append(s.hours, smp)
		if len(s.hours) > hoursKept {
			s.hours = s.hours[len(s.hours)-hoursKept:]
		}
	}
}

// Rates are message and traffic sums over the recorded window.
type Rates struct {
	Minute Totals `json:"minute"` // the latest full minute sample
	Hour   Totals `json:"hour"`   // the last 60 minutes
	Day    Totals `json:"day"`    // the last 24 hourly buckets (only as long as the process has been running)
}

// View returns copies of the rings and the window sums.
func (s *Series) View() (minutes, hours []Sample, r Rates) {
	s.mu.Lock()
	defer s.mu.Unlock()
	minutes, hours = append([]Sample(nil), s.minutes...), append([]Sample(nil), s.hours...)
	if n := len(minutes); n > 0 {
		r.Minute = minutes[n-1].D
	}
	for _, m := range minutes {
		r.Hour.add(m.D)
	}
	for _, h := range hours {
		r.Day.add(h.D)
	}
	return
}

// LastCPU is the CPU percentage of the latest sample.
func (s *Series) LastCPU() float64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if n := len(s.minutes); n > 0 {
		return s.minutes[n-1].CPUPct
	}
	return 0
}

// RetentionInfo is the outcome of the last retention purge.
type RetentionInfo struct {
	At       time.Time
	OK       bool
	Messages int64
	Chats    int64
}

var (
	retMu sync.Mutex
	ret   RetentionInfo
)

// RetentionRan records a purge run (store.RunRetention calls it).
func RetentionRan(at time.Time, ok bool, messages, chats int64) {
	retMu.Lock()
	ret = RetentionInfo{at, ok, messages, chats}
	retMu.Unlock()
}

// Retention returns the last recorded purge (zero At = has not run since start).
func Retention() RetentionInfo {
	retMu.Lock()
	defer retMu.Unlock()
	return ret
}

type countingBody struct {
	rc io.ReadCloser
}

func (b countingBody) Read(p []byte) (int, error) {
	n, err := b.rc.Read(p)
	C.HTTPBytesIn.Add(int64(n))
	return n, err
}
func (b countingBody) Close() error { return b.rc.Close() }

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	n, err := w.ResponseWriter.Write(b)
	C.HTTPBytesOut.Add(int64(n))
	return n, err
}

// Unwrap lets http.ResponseController reach the real writer (read deadlines, flushing).
func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// HTTP counts REST requests (paths under /api/ only; the WebSocket and static files pass through untouched).
func HTTP(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			next.ServeHTTP(w, r)
			return
		}
		if r.Body != nil && r.Body != http.NoBody {
			r.Body = countingBody{r.Body}
		}
		sw := &statusWriter{ResponseWriter: w}
		next.ServeHTTP(sw, r)
		st := sw.status
		if st == 0 {
			st = http.StatusOK
		}
		C.Requests.Add(1)
		switch {
		case st >= 500:
			C.Resp5xx.Add(1)
		case st >= 400:
			C.Resp4xx.Add(1)
		case st < 300:
			C.Resp2xx.Add(1)
		}
		if st == http.StatusTooManyRequests {
			C.RateLimited.Add(1)
		}
		switch {
		case r.URL.Path == "/api/auth/login" && (st == http.StatusUnauthorized || st == http.StatusForbidden):
			C.FailedLogins.Add(1)
		case r.URL.Path == "/api/register" && st == http.StatusCreated:
			C.Registrations.Add(1)
		}
	})
}
