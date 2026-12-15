package load

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/model"
	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

// {{$uuid}} is fresh per request; {{$vu}} is 1..N; {{$iteration}} counts 1, 2, ... per VU.
func TestDynamicVarsInLoadRun(t *testing.T) {
	type hit struct{ key, vu, it string }
	var mu sync.Mutex
	var hits []hit
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		hits = append(hits, hit{r.Header.Get("Idempotency-Key"), r.Header.Get("X-VU"), r.Header.Get("X-Iteration")})
		mu.Unlock()
	}))
	defer srv.Close()
	req := &model.Request{Name: "pay", Method: "POST", URL: srv.URL + "/pay", Body: model.Body{Type: "none"}, Auth: model.Auth{Type: "none"},
		Headers: []model.KeyValue{{Name: "Idempotency-Key", Value: "{{$uuid}}", Enabled: true}, {Name: "X-VU", Value: "{{$vu}}", Enabled: true}, {Name: "X-Iteration", Value: "{{$iteration}}", Enabled: true}}}
	n := 30
	p := Profile{Kind: KindFixed, VUs: 3, Duration: 30 * time.Second, Iterations: &n}
	rep, err := Run(context.Background(), []discover.Item{{Label: "pay", Name: "pay", File: "pay.json", Request: req}}, runner.Options{Timeout: time.Second}, Config{Profile: &p})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Requests != 30 || rep.Errors != 0 {
		t.Fatalf("%+v", rep)
	}
	keys := map[string]bool{}
	perVU := map[string][]int{}
	for _, h := range hits {
		if keys[h.key] || len(h.key) != 36 {
			t.Fatalf("idempotency key not unique / not a uuid: %q", h.key)
		}
		keys[h.key] = true
		it, _ := strconv.Atoi(h.it)
		perVU[h.vu] = append(perVU[h.vu], it)
	}
	for vu, its := range perVU {
		if vu != "1" && vu != "2" && vu != "3" {
			t.Fatalf("vu %q", vu)
		}
		for i, it := range its {
			if it != i+1 {
				t.Fatalf("vu %s iterations %v", vu, its)
			}
		}
	}
}
