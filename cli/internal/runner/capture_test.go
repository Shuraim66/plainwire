package runner

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/model"
)

func chainServer(t *testing.T, seen *[]string) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*seen = append(*seen, r.URL.RequestURI()+" auth="+r.Header.Get("Authorization"))
		switch {
		case r.URL.Path == "/login":
			w.Header().Set("X-Session-Id", "sess-777")
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"access_token":"SECRET-TOKEN-123","user":{"id":7}}`))
		case strings.HasPrefix(r.URL.Path, "/users/"):
			_, _ = w.Write([]byte(`{"ok":` + map[bool]string{true: "true", false: "false"}[r.Header.Get("Authorization") == "Bearer SECRET-TOKEN-123"] + `}`))
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func parse(t *testing.T, js string) *model.Request {
	t.Helper()
	r, err := model.ParseRequest([]byte(js))
	if err != nil {
		t.Fatal(err)
	}
	return r
}

const loginJSON = `{"kind":"request","version":1,"name":"login","method":"POST","url":"{{base}}/login","params":[],"headers":[],"body":{"type":"none"},"auth":{"type":"none"},
 "capture":[{"var":"token","source":"json","path":"$.access_token"},{"var":"uid","source":"json","path":"$.user.id"},{"var":"sid","source":"header","name":"x-session-id","secret":true}]}`
const meJSON = `{"kind":"request","version":1,"name":"me","method":"GET","url":"{{base}}/users/{{uid}}?s={{sid}}","params":[],"headers":[],"body":{"type":"none"},"auth":{"type":"bearer","token":"{{token}}"},
 "expect":{"assertions":[{"source":"json","path":"$.ok","op":"equals","value":true}]}}`

func TestCaptureChainingAndMasking(t *testing.T) {
	var seen []string
	srv := chainServer(t, &seen)
	captured := model.VarMap{}
	s := Run(context.Background(), []discover.Item{item("login", parse(t, loginJSON)), item("me", parse(t, meJSON))},
		Options{Timeout: 5 * time.Second, Maps: []model.VarMap{{"base": srv.URL, "token": "stale", "uid": "1"}}, Captured: captured})
	if s.Passed != 2 {
		t.Fatalf("passed %d: %+v", s.Passed, s.Results)
	}
	if seen[1] != "/users/7?s=sess-777 auth=Bearer SECRET-TOKEN-123" {
		t.Fatalf("second request: %s", seen[1])
	}
	if captured["token"] != "SECRET-TOKEN-123" || captured["uid"] != "7" || captured["sid"] != "sess-777" {
		t.Fatalf("captured %v", captured)
	}
	out, _ := json.Marshal(s.Results)
	for _, secret := range []string{"SECRET-TOKEN-123", "sess-777"} {
		if strings.Contains(string(out), secret) {
			t.Fatalf("secret %q leaked: %s", secret, out)
		}
	}
	if !strings.Contains(string(out), "capture {{token}} from json $.access_token") {
		t.Fatalf("capture check missing: %s", out)
	}
}

func TestCaptureFailureBlocksDependent(t *testing.T) {
	var seen []string
	srv := chainServer(t, &seen)
	bad := parse(t, strings.Replace(loginJSON, "/login", "/nope", 1))
	s := Run(context.Background(), []discover.Item{item("login", bad), item("me", parse(t, meJSON))},
		Options{Timeout: 5 * time.Second, Maps: []model.VarMap{{"base": srv.URL}}})
	if s.Failed != 2 || len(seen) != 1 {
		t.Fatalf("failed %d seen %v", s.Failed, seen)
	}
	if !strings.Contains(s.Results[0].Reason, "capture {{token}}") || !strings.Contains(s.Results[1].Reason, "{{uid}}") {
		t.Fatalf("reasons: %q / %q", s.Results[0].Reason, s.Results[1].Reason)
	}
}

func TestCaptureHostPolicyStillApplies(t *testing.T) {
	var seen []string
	srv := chainServer(t, &seen)
	first := parse(t, strings.Replace(loginJSON, `"capture":[`, `"capture":[{"var":"next","source":"header","name":"x-session-id"},`, 1))
	hop := parse(t, `{"kind":"request","version":1,"name":"hop","method":"GET","url":"http://{{next}}.invalid/x","params":[],"headers":[],"body":{"type":"none"},"auth":{"type":"none"}}`)
	p, err := NewHostPolicy([]string{srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := Run(context.Background(), []discover.Item{item("first", first), item("hop", hop)},
		Options{Timeout: 5 * time.Second, Maps: []model.VarMap{{"base": srv.URL}}, Hosts: p})
	if s.Results[1].Sent || s.Results[1].Passed || len(seen) != 1 || !strings.Contains(s.Results[1].Reason, "not in --allow-host") {
		t.Fatalf("hop to a captured host outside --host was sent: %+v", s.Results[1])
	}
}
