package load

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/model"
	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

func item(u string) discover.Item {
	r := &model.Request{Name: "r", Method: "GET", URL: u, Body: model.Body{Type: "none"}, Auth: model.Auth{Type: "none"}}
	return discover.Item{Label: "r", Name: "r", File: "r.json", Request: r}
}

func TestPercentileAndValidate(t *testing.T) {
	s := []float64{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}
	if Percentile(s, 50) != 5 || Percentile(s, 95) != 10 || Percentile(s, 99) != 10 || Percentile(s, 1) != 1 || Percentile(nil, 50) != 0 {
		t.Fatal("nearest-rank percentiles")
	}
	for _, c := range []Config{{VUs: 0, Duration: time.Second}, {VUs: 1001, Duration: time.Second}, {VUs: 1, Duration: 500 * time.Millisecond},
		{VUs: 1, Duration: 11 * time.Minute}, {VUs: 1, Duration: time.Second, RPS: 1001}, {VUs: 1, Duration: time.Second, RPS: -1}} {
		if c.Validate() == nil {
			t.Errorf("%+v should be refused", c)
		}
	}
}

func TestRateCapStatusAndLatency(t *testing.T) {
	var hits atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := hits.Add(1)
		time.Sleep(2 * time.Millisecond)
		if n%10 == 0 {
			w.WriteHeader(500)
		}
	}))
	defer srv.Close()
	rep, err := Run(context.Background(), []discover.Item{item(srv.URL + "/x")}, runner.Options{Timeout: 2 * time.Second}, Config{VUs: 4, Duration: 2 * time.Second, RPS: 50})
	if err != nil {
		t.Fatal(err)
	}
	// 50 req/s for 2s with burst 1: about 100 requests, never far above.
	if rep.Requests < 80 || rep.Requests > 110 || rep.RPS > 56 {
		t.Fatalf("rate cap not honoured: %+v", rep)
	}
	if int64(rep.Requests) != hits.Load() {
		t.Fatalf("every admitted request is counted once: %d vs %d", rep.Requests, hits.Load())
	}
	if rep.Status["500"] == 0 || rep.Errors != rep.Status["500"] || rep.ErrorRate <= 0 || rep.TopErrors[0].Count != rep.Errors {
		t.Fatalf("errors: %+v", rep)
	}
	l := rep.LatencyMs
	if !(l.Min > 0 && l.Min <= l.P50 && l.P50 <= l.P95 && l.P95 <= l.P99 && l.P99 <= l.Max && l.Mean > 0) {
		t.Fatalf("latency %+v", l)
	}
	if b, _ := json.Marshal(rep); !strings.Contains(string(b), `"p99"`) {
		t.Fatal("json fields")
	}
}

func TestTransportErrorsKeepLoopingAndNothingSentStops(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	u := srv.URL
	srv.Close() // connection refused from now on
	rep, err := Run(context.Background(), []discover.Item{item(u)}, runner.Options{Timeout: time.Second}, Config{VUs: 2, Duration: time.Second, RPS: 20})
	if err != nil || rep.Requests < 10 || rep.Errors != rep.Requests || rep.Status["error"] != rep.Requests {
		t.Fatalf("refused connections must keep being measured: %+v %v", rep, err)
	}
	start := time.Now()
	rep, _ = Run(context.Background(), []discover.Item{item("http://127.0.0.1:1/{{missing}}")}, runner.Options{Timeout: time.Second}, Config{VUs: 3, Duration: 5 * time.Second})
	if time.Since(start) > 2*time.Second || rep.Requests != 3 || rep.Errors != 3 {
		t.Fatalf("unresolved requests must not spin for the whole duration: %v %+v", time.Since(start), rep)
	}
}

func TestHostPolicyBlocksOtherOrigins(t *testing.T) {
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("load reached a non-pinned origin") }))
	defer other.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, strings.Replace(other.URL, "127.0.0.1", "localhost", 1), http.StatusFound)
	}))
	defer srv.Close()
	pol, _ := runner.NewHostPolicy([]string{srv.URL})
	rep, _ := Run(context.Background(), []discover.Item{item(srv.URL)}, runner.Options{Timeout: time.Second, Hosts: pol}, Config{VUs: 1, Duration: time.Second, RPS: 5})
	if rep.Errors == 0 || !strings.Contains(rep.TopErrors[0].Reason, "not in --allow-host") {
		t.Fatalf("%+v", rep)
	}
}

// A 200 whose assertion fails is a failed check, not an HTTP error; a 500 is an HTTP error.
func TestFailedChecksAreSeparateFromHTTPErrors(t *testing.T) {
	var hits atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hits.Add(1)%4 == 0 {
			w.WriteHeader(500)
		}
		_, _ = w.Write([]byte(`{"ok":false}`))
	}))
	defer srv.Close()
	r, err := model.ParseRequest([]byte(`{"kind":"request","name":"r","method":"GET","url":"` + srv.URL + `/x","expect":{"assertions":[{"source":"json","path":"$.ok","op":"equals","value":true}]}}`))
	if err != nil {
		t.Fatal(err)
	}
	it := discover.Item{Label: "r", Name: "r", File: "r.json", Request: r}
	rep, err := Run(context.Background(), []discover.Item{it}, runner.Options{Timeout: 2 * time.Second}, Config{VUs: 1, Duration: time.Second, RPS: 40})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Requests < 8 || rep.Errors != rep.Status["500"] || rep.FailedChecks != rep.Status["200"] || rep.Errors+rep.FailedChecks != rep.Requests {
		t.Fatalf("split: %+v", rep)
	}
	if rep.ErrorRate >= 0.5 || rep.FailedCheckRate <= 0.5 {
		t.Fatalf("rates: %+v", rep)
	}
	pr := rep.PerRequest[0]
	if pr.Errors != rep.Errors || pr.FailedChecks != rep.FailedChecks || pr.FailedCheckRate != rep.FailedCheckRate {
		t.Fatalf("per request: %+v", pr)
	}
}
