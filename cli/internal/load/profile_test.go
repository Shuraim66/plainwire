package load

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

func okServer(t *testing.T, onHit func()) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if onHit != nil {
			onHit()
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestRampProfileActuallyRamps(t *testing.T) {
	var mu sync.Mutex
	var hits []time.Time
	srv := okServer(t, func() { mu.Lock(); hits = append(hits, time.Now()); mu.Unlock(); time.Sleep(10 * time.Millisecond) })
	start := time.Now()
	p := Profile{Kind: KindRamp, VUs: 8, RampUp: 3 * time.Second, Duration: 2 * time.Second}
	rep, err := Run(context.Background(), []discover.Item{item(srv.URL)}, runner.Options{Timeout: time.Second}, Config{Profile: &p})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Profile != "ramp" || rep.MaxVUs != 8 || rep.VUs != 8 {
		t.Fatalf("%+v", rep)
	}
	first, hold := 0, 0
	mu.Lock()
	for _, h := range hits {
		switch d := h.Sub(start); {
		case d < time.Second:
			first++
		case d >= 3*time.Second:
			hold++
		}
	}
	mu.Unlock()
	// ~1 VU in the first second (target 8*(1/3) at the end), 8 VUs while holding (2s).
	if first == 0 || first*3 >= hold {
		t.Fatalf("no ramp: first second %d requests, hold %d", first, hold)
	}
}

func TestIterationsModeRunsExactlyN(t *testing.T) {
	var hits atomic.Int64
	srv := okServer(t, func() { hits.Add(1) })
	n := 25
	p := Profile{Kind: KindFixed, VUs: 4, Duration: 10 * time.Second, Iterations: &n}
	begin := time.Now()
	rep, err := Run(context.Background(), []discover.Item{item(srv.URL)}, runner.Options{Timeout: time.Second}, Config{Profile: &p})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Requests != n || hits.Load() != int64(n) || rep.Iterations != n || time.Since(begin) > 5*time.Second {
		t.Fatalf("want %d requests/iterations: %+v hits %d", n, rep, hits.Load())
	}
}

func TestThinkTimeReducesThroughput(t *testing.T) {
	srv := okServer(t, nil)
	run := func(think time.Duration) Report {
		p := Profile{Kind: KindFixed, VUs: 2, Duration: time.Second, ThinkTime: think, ThinkSet: true}
		rep, err := Run(context.Background(), []discover.Item{item(srv.URL)}, runner.Options{Timeout: time.Second}, Config{Profile: &p})
		if err != nil {
			t.Fatal(err)
		}
		return rep
	}
	fast, slow := run(0), run(200*time.Millisecond)
	// 2 VUs, 1s, 200ms think: at most about 2*(1000/200+1) = 12 iterations.
	if slow.Requests > 14 || slow.Requests == 0 || fast.Requests < slow.Requests*5 {
		t.Fatalf("think time: fast %d, slow %d", fast.Requests, slow.Requests)
	}
}

func TestPerRequestStatsAndThreshold(t *testing.T) {
	srv := okServer(t, func() { time.Sleep(3 * time.Millisecond) })
	a, b := item(srv.URL+"/a"), item(srv.URL+"/b")
	a.Label, b.Label = "first", "second"
	th := 0.0001
	p := Profile{Kind: KindFixed, VUs: 2, Duration: time.Second, RPS: 40, P95ThresholdMs: &th}
	rep, err := Run(context.Background(), []discover.Item{a, b}, runner.Options{Timeout: time.Second}, Config{Profile: &p})
	if err != nil {
		t.Fatal(err)
	}
	if len(rep.PerRequest) != 2 || rep.PerRequest[0].Name != "first" || rep.PerRequest[1].Name != "second" {
		t.Fatalf("%+v", rep.PerRequest)
	}
	sum := 0
	for _, r := range rep.PerRequest {
		if r.Requests == 0 || r.RPS <= 0 || r.LatencyMs.P90 <= 0 {
			t.Fatalf("%+v", r)
		}
		sum += r.Requests
	}
	if sum != rep.Requests || rep.LatencyMs.P90 <= 0 || rep.LatencyMs.P90 > rep.LatencyMs.P95 {
		t.Fatalf("%+v", rep)
	}
	if rep.Threshold == nil || rep.Threshold.Pass || rep.Threshold.P95Ms != rep.LatencyMs.P95 {
		t.Fatalf("threshold must fail: %+v", rep.Threshold)
	}
}

func TestRunRefusesInvalidProfile(t *testing.T) {
	p := Profile{Kind: "burst", VUs: 1, Duration: time.Second}
	if _, err := Run(context.Background(), nil, runner.Options{}, Config{Profile: &p}); err == nil {
		t.Fatal("invalid profile must be refused")
	}
}
