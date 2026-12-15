package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestLoadCommand(t *testing.T) {
	var hits atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	defer srv.Close()
	dir := t.TempDir()
	write(t, filepath.Join(dir, "api", "ping.json"), `{"kind":"request","version":1,"name":"ping","method":"GET","url":"{{base}}/ping","headers":[{"name":"X-Token","value":"{{token}}"}]}`)
	write(t, filepath.Join(dir, "remote", "r.json"), `{"kind":"request","version":1,"name":"r","method":"GET","url":"http://plainwire-load-test.invalid/"}`)
	run := func(stdin string, tty bool, args ...string) (int, string, string) {
		var out, errb bytes.Buffer
		code := Main(append([]string{"load"}, args...), Env{Stdout: &out, Stderr: &errb, Getwd: func() (string, error) { return dir, nil },
			Stdin: strings.NewReader(stdin), IsTTY: func() bool { return tty }})
		return code, out.String(), errb.String()
	}

	// Loopback: allowed without confirmation; JSON report; secret var masked in any error text.
	code, out, errs := run("", false, "api", "--var", "base="+srv.URL, "--var", "token=tok-SECRET-55", "--vus", "2", "--duration", "1s", "--rps", "30", "--reporter", "json")
	var rep struct {
		Requests int                             `json:"requests"`
		Errors   int                             `json:"errors"`
		RPS      float64                         `json:"rps"`
		Latency  struct{ P50, P95, P99 float64 } `json:"latencyMs"`
	}
	if err := json.Unmarshal([]byte(out), &rep); err != nil || code != ExitOK || rep.Requests < 20 || rep.Requests > 35 || rep.Errors != 0 || rep.Latency.P99 <= 0 {
		t.Fatalf("exit %d %v %+v\n%s\n%s", code, err, rep, out, errs)
	}
	if !strings.Contains(errs, "WARNING: this generates load") || strings.Contains(out+errs, "tok-SECRET-55") {
		t.Fatalf("stderr: %s", errs)
	}

	// Non-loopback without --allow-host and no terminal: refused, nothing sent.
	code, _, errs = run("", false, "remote", "--duration", "1s")
	if code != ExitUsage || !strings.Contains(errs, "refusing to send load to http://plainwire-load-test.invalid") {
		t.Fatalf("no-tty: %d %s", code, errs)
	}
	// Interactive: anything but "yes" aborts.
	code, _, errs = run("y\n", true, "remote", "--duration", "1s")
	if code != ExitUsage || !strings.Contains(errs, "Type yes to confirm") || !strings.Contains(errs, "not confirmed, nothing was sent") {
		t.Fatalf("tty no: %d %s", code, errs)
	}
	// "yes" proceeds (the .invalid host fails to resolve: errors, exit 1).
	code, out, errs = run("yes\n", true, "remote", "--duration", "1s", "--rps", "5", "--timeout", "300ms")
	if code != ExitFailed || !strings.Contains(out, "errors ") {
		t.Fatalf("tty yes: %d %s %s", code, out, errs)
	}
	// Pinned with --allow-host: no prompt needed.
	code, _, errs = run("", false, "remote", "--allow-host", "http://plainwire-load-test.invalid", "--duration", "1s", "--rps", "5", "--timeout", "300ms")
	if code != ExitFailed || strings.Contains(errs, "Type yes") {
		t.Fatalf("pinned: %d %s", code, errs)
	}
	// Caps and usage.
	for _, bad := range [][]string{{"api", "--vus", "1001"}, {"api", "--profile", "burst"}, {"api", "--base-vus", "1"}, {"api", "--iterations", "0"}, {"api", "--threshold-p95", "0"}, {"api", "--think-time", "2m"}, {"api", "--duration", "11m"}, {"api", "--rps", "1001"}, {}, {"api", "--reporter", "html"}} {
		if c, _, e := run("", false, bad...); c != ExitUsage {
			t.Fatalf("%v: exit %d %s", bad, c, e)
		}
	}
	// Unresolved host is refused before anything is sent.
	before := hits.Load()
	if c, _, e := run("", false, "api", "--duration", "1s"); c != ExitUsage || !strings.Contains(e, "host must resolve") || hits.Load() != before {
		t.Fatalf("unresolved: %d %s", c, e)
	}

	// Profiles, iterations, per-request stats and the p95 threshold gate the exit code.
	code, out, errs = run("", false, "api", "--var", "base="+srv.URL, "--var", "token=t", "--vus", "2", "--iterations", "7", "--duration", "5s", "--threshold-p95", "60000", "--reporter", "json")
	var rep2 struct {
		Requests   int `json:"requests"`
		Iterations int `json:"iterations"`
		Profile    string
		PerRequest []struct{ Name string } `json:"perRequest"`
		Threshold  *struct{ Pass bool }    `json:"threshold"`
	}
	if err := json.Unmarshal([]byte(out), &rep2); err != nil || code != ExitOK || rep2.Requests != 7 || rep2.Iterations != 7 || rep2.Profile != "fixed" || len(rep2.PerRequest) != 1 || rep2.Threshold == nil || !rep2.Threshold.Pass {
		t.Fatalf("iterations: exit %d %v %+v\n%s\n%s", code, err, rep2, out, errs)
	}
	code, out, _ = run("", false, "api", "--var", "base="+srv.URL, "--var", "token=t", "--iterations", "3", "--duration", "5s", "--threshold-p95", "0.0001")
	if code != ExitFailed || !strings.Contains(out, "threshold      p95 ") || !strings.Contains(out, ": FAIL") || !strings.Contains(out, "p90") || !strings.Contains(out, "ping") {
		t.Fatalf("threshold fail: exit %d\n%s", code, out)
	}
	code, out, errs = run("", false, "api", "--var", "base="+srv.URL, "--var", "token=t", "--profile", "ramp", "--vus", "3", "--ramp-up", "1s", "--duration", "1s", "--ramp-down", "1s", "--threshold-p95", "60000")
	if code != ExitOK || !strings.Contains(out, ": PASS") || !strings.Contains(out, "ramp") {
		t.Fatalf("ramp: exit %d\n%s\n%s", code, out, errs)
	}
	// High VU counts print a warning.
	if _, _, e := run("", false, "api", "--var", "base="+srv.URL, "--var", "token=t", "--vus", "101", "--iterations", "1", "--duration", "2s"); !strings.Contains(e, "High load: 101 virtual users") {
		t.Fatalf("high load warning missing: %s", e)
	}
}
