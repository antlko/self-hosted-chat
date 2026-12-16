package admin_test

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"self-hosted-chat/internal/metrics"
)

type statsBody struct {
	UptimeSec int64          `json:"uptimeSec"`
	Build     map[string]any `json:"build"`
	Process   map[string]any `json:"process"`
	DB        map[string]any `json:"db"`
	Counts    map[string]any `json:"counts"`
	Online    map[string]int `json:"online"`
	Traffic   metrics.Totals `json:"traffic"`
	Rates     struct {
		Hour metrics.Totals `json:"hour"`
	} `json:"rates"`
	Series struct {
		Minutes []metrics.Sample `json:"minutes"`
		Hours   []metrics.Sample `json:"hours"`
	} `json:"series"`
	Retention map[string]any `json:"retention"`
	Calls     map[string]any `json:"calls"`
}

func TestAdminStats(t *testing.T) {
	st, srv, adm, usr := setup(t)
	_ = st
	front := httptest.NewServer(metrics.HTTP(srv.Config.Handler)) // the same wrapper server.NewWith installs
	t.Cleanup(front.Close)

	if c, _ := do(t, front, usr.UserID, "GET", "/api/admin/stats", nil); c != 403 {
		t.Fatalf("non-admin: %d", c)
	}
	code, body := do(t, front, adm.UserID, "GET", "/api/admin/stats", nil)
	if code != 200 {
		t.Fatalf("admin: %d %s", code, body)
	}
	var s1 statsBody
	if err := json.Unmarshal([]byte(body), &s1); err != nil {
		t.Fatal(err)
	}
	if s1.Build["go"] == "" || s1.Process["goroutines"] == nil || s1.DB["sizeBytes"] == nil || s1.Calls["mode"] != "none" || s1.UptimeSec < 0 {
		t.Fatalf("shape: %s", body)
	}
	if got := s1.Counts["total"].(float64); got < 2 {
		t.Fatalf("users total %v", got)
	}
	if s1.Counts["admins"].(float64) < 1 || s1.Counts["active"].(float64) < 2 {
		t.Fatalf("counts %v", s1.Counts)
	}
	if len(s1.Series.Minutes) == 0 || len(s1.Series.Hours) == 0 {
		t.Fatalf("series empty at start")
	}
	// No identifying data: the body never contains a user id.
	if strings.Contains(body, adm.UserID) || strings.Contains(body, usr.UserID) {
		t.Fatal("stats leak a user id")
	}

	// Counters grow with traffic.
	metrics.C.Messages.Add(3)
	metrics.C.FailedLogins.Add(1)
	do(t, front, adm.UserID, "GET", "/api/admin/users", nil)
	do(t, front, usr.UserID, "GET", "/api/admin/users", nil) // 403 -> 4xx
	_, body = do(t, front, adm.UserID, "GET", "/api/admin/stats", nil)
	var s2 statsBody
	_ = json.Unmarshal([]byte(body), &s2)
	if s2.Traffic.Messages < s1.Traffic.Messages+3 || s2.Traffic.FailedLogins < s1.Traffic.FailedLogins+1 {
		t.Fatalf("counters: %+v -> %+v", s1.Traffic, s2.Traffic)
	}
	if s2.Traffic.Requests < s1.Traffic.Requests+3 || s2.Traffic.Resp4xx < s1.Traffic.Resp4xx+1 || s2.Traffic.HTTPBytesOut <= s1.Traffic.HTTPBytesOut {
		t.Fatalf("http counters: %+v -> %+v", s1.Traffic, s2.Traffic)
	}
}

func TestSeriesRings(t *testing.T) {
	var s metrics.Series
	base := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	for i := 0; i < 130; i++ {
		metrics.C.Messages.Add(1)
		s.Sample(base.Add(time.Duration(i)*time.Minute), func() int { return 2 })
	}
	m, h, r := s.View()
	if len(m) != 60 || len(h) > 24 || len(h) < 3 {
		t.Fatalf("ring sizes %d %d", len(m), len(h))
	}
	if r.Hour.Messages != 60 || r.Day.Messages != 129 || r.Minute.Messages != 1 {
		t.Fatalf("rates %+v", r)
	}
}
