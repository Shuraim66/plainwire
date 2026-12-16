package runner

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/model"
)

// Mirrors test/data-runs.test.ts "runIterations".
func TestRunIterationsOrderIsolationParallel(t *testing.T) {
	var inflight, peak int32
	var mu sync.Mutex
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := atomic.AddInt32(&inflight, 1)
		for {
			p := atomic.LoadInt32(&peak)
			if n <= p || atomic.CompareAndSwapInt32(&peak, p, n) {
				break
			}
		}
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		seen = append(seen, r.Method+" "+r.URL.RequestURI()+" "+string(body))
		mu.Unlock()
		if strings.Contains(r.URL.Path, "bob") {
			time.Sleep(40 * time.Millisecond)
		} else {
			time.Sleep(2 * time.Millisecond)
		}
		atomic.AddInt32(&inflight, -1)
		if strings.HasPrefix(r.URL.Path, "/login/") {
			fmt.Fprintf(w, `{"token":"T-%s"}`, strings.TrimPrefix(r.URL.Path, "/login/"))
			return
		}
		if r.URL.Query().Get("t") != "T-ada" {
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	login := parseReq(t, map[string]any{"kind": "request", "version": 1, "name": "login", "method": "POST", "url": srv.URL + "/login/{{user}}",
		"body": map[string]any{"type": "json", "content": `{"password":"{{password}}"}`}, "capture": []any{map[string]any{"var": "tok", "source": "json", "path": "$.token"}}})
	me := parseReq(t, map[string]any{"kind": "request", "version": 1, "name": "me", "method": "GET", "url": srv.URL + "/me?t={{tok}}", "expect": map[string]any{"status": 200}})
	items := []discover.Item{item("login", login), item("me", me)}
	rows := []model.VarMap{{"user": "ada", "password": `p,w "1"`, "expected": "200"}, {"user": "bob", "password": "pw2", "expected": "404"}}
	var emitted []string
	s, err := RunIterations(context.Background(), items, Options{Timeout: 5 * time.Second, OnResult: func(r Result, _ int) {
		emitted = append(emitted, fmt.Sprintf("%d:%s", r.Iteration, r.Label))
	}}, IterOptions{Rows: rows, Parallel: 2})
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, r := range s.Results {
		got = append(got, fmt.Sprintf("%d:%s:%v", r.Iteration, r.Label, r.Passed))
	}
	if strings.Join(got, ",") != "1:login:true,1:me:true,2:login:true,2:me:false" {
		t.Fatalf("results %v", got)
	}
	if strings.Join(emitted, ",") != "1:login,1:me,2:login,2:me" {
		t.Fatalf("emitted %v", emitted)
	}
	if peak != 2 || s.Passed != 3 || s.Failed != 1 {
		t.Fatalf("peak %d passed %d failed %d", peak, s.Passed, s.Failed)
	}
	if !strings.Contains(strings.Join(seen, "\n"), "GET /me?t=T-bob ") {
		t.Fatalf("bob's iteration must use bob's own capture: %v", seen)
	}
	if out, _ := json.Marshal(s); strings.Contains(string(out), "pw2") {
		t.Fatal("secret-looking data column leaked")
	}
}

func TestRunIterationsRepeatAndPlan(t *testing.T) {
	var urls []string
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		urls = append(urls, r.URL.Path)
		mu.Unlock()
	}))
	defer srv.Close()
	r := req("GET", srv.URL+"/{{user}}")
	s, err := RunIterations(context.Background(), []discover.Item{item("p", r)}, Options{Timeout: 5 * time.Second, Maps: []model.VarMap{{"user": "base"}}},
		IterOptions{Rows: []model.VarMap{{"user": "a"}, {"user": "b"}}, Count: 3})
	if err != nil || strings.Join(urls, ",") != "/a,/b,/a" || len(s.Results) != 3 || s.Results[2].Iteration != 3 {
		t.Fatalf("%v %v %+v", err, urls, s.Results)
	}
	for _, c := range []struct {
		rows        []model.VarMap
		count, par  int
		wantN, want int
		err         string
	}{
		{nil, 0, 0, 1, 1, ""}, {[]model.VarMap{{}, {}, {}}, 0, 8, 3, 3, ""}, {[]model.VarMap{}, 1, 1, 0, 0, "no rows"},
		{nil, -1, 1, 0, 0, "--iterations"}, {nil, 2, 17, 0, 0, "--parallel"},
	} {
		n, p, err := Plan(c.rows, c.count, c.par)
		if c.err != "" {
			if err == nil || !strings.Contains(err.Error(), c.err) {
				t.Errorf("want %q got %v", c.err, err)
			}
		} else if n != c.wantN || p != c.want || err != nil {
			t.Errorf("Plan(%v,%d,%d) = %d,%d,%v", c.rows, c.count, c.par, n, p, err)
		}
	}
}

func TestIterationVarIsDataRowNumber(t *testing.T) {
	var urls []string
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		urls = append(urls, r.URL.Path)
		mu.Unlock()
	}))
	defer srv.Close()
	r := req("GET", srv.URL+"/{{user}}/{{$iteration}}")
	_, err := RunIterations(context.Background(), []discover.Item{item("p", r)}, Options{Timeout: 5 * time.Second, Maps: []model.VarMap{model.DynamicVars}},
		IterOptions{Rows: []model.VarMap{{"user": "a"}, {"user": "b"}}, Count: 3})
	if err != nil || strings.Join(urls, ",") != "/a/1,/b/2,/a/1" {
		t.Fatalf("%v %v", err, urls)
	}
	urls = nil
	_, _ = RunIterations(context.Background(), []discover.Item{item("p", req("GET", srv.URL+"/x/{{$iteration}}"))}, Options{Timeout: 5 * time.Second, Maps: []model.VarMap{model.DynamicVars}}, IterOptions{Count: 2})
	if strings.Join(urls, ",") != "/x/1,/x/2" {
		t.Fatalf("%v", urls)
	}
}
