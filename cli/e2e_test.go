package cli_test

// End-to-end: build the real binary, run it against testdata/e2e/api and a
// local httptest server, and check exit codes, JUnit output and masking.

import (
	"encoding/xml"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

const e2eSecret = "e2e-s3cret-token-value"

func buildBinary(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "plainwire")
	cmd := exec.Command("go", "build", "-o", bin, "./cmd/plainwire")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	return bin
}

// project copies testdata/e2e into a temp dir with a real .env file.
func project(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.CopyFS(dir, os.DirFS("testdata/e2e")); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(dir, "dotenv.txt"), filepath.Join(dir, ".env")); err != nil {
		t.Fatal(err)
	}
	return dir
}

// lockedString is written by the test server goroutine and read by the test (race-free).
type lockedString struct {
	mu sync.Mutex
	v  string
}

func (l *lockedString) Set(v string) { l.mu.Lock(); l.v = v; l.mu.Unlock() }
func (l *lockedString) Get() string  { l.mu.Lock(); defer l.mu.Unlock(); return l.v }

func server(t *testing.T, sawAuth *lockedString) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok":
			w.WriteHeader(200)
		case "/auth":
			sawAuth.Set(r.Header.Get("Authorization") + "|" + r.URL.Query().Get("who"))
			if r.Header.Get("Authorization") != "Bearer "+e2eSecret {
				w.WriteHeader(401)
				return
			}
			w.Header().Set("Set-Cookie", "session="+e2eSecret)
			w.WriteHeader(200)
		case "/created":
			if r.Method == "POST" {
				w.WriteHeader(201)
				return
			}
			w.WriteHeader(405)
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func run(t *testing.T, bin, dir string, args ...string) (string, int) {
	t.Helper()
	cmd := exec.Command(bin, args...)
	cmd.Dir = dir
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + dir, "API_TOKEN=from-os-should-not-be-used"}
	out, err := cmd.CombinedOutput()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code = ee.ExitCode()
	} else if err != nil {
		t.Fatal(err)
	}
	return string(out), code
}

type junit struct {
	Tests    int `xml:"tests,attr"`
	Failures int `xml:"failures,attr"`
	Cases    []struct {
		Name    string    `xml:"name,attr"`
		Failure *struct{} `xml:"failure"`
	} `xml:"testsuite>testcase"`
}

func TestEndToEnd(t *testing.T) {
	if testing.Short() {
		t.Skip("builds the binary")
	}
	bin := buildBinary(t)
	var sawAuth lockedString
	srv := server(t, &sawAuth)
	dir := project(t)

	// All pass, table output, environment + .env + --var precedence.
	out, code := run(t, bin, dir, "run", "--env", "ci", "--var", "baseUrl="+srv.URL, "--verbose")
	if code != 0 {
		t.Fatalf("exit %d, want 0\n%s", code, out)
	}
	if got := sawAuth.Get(); got != "Bearer "+e2eSecret+"|env-file" {
		t.Errorf("server saw %q", got)
	}
	order := []string{"Health", "Who am I", "users/Create user", "users/admin/Delete user"}
	last := -1
	for _, name := range order {
		i := strings.Index(out, name)
		if i < 0 || i < last {
			t.Fatalf("order wrong, %q at %d after %d\n%s", name, i, last, out)
		}
		last = i
	}
	if strings.Contains(out, e2eSecret) {
		t.Fatalf("secret leaked in table output:\n%s", out)
	}

	// --var beats .env: wrong token -> 401 -> exit 1, JUnit written.
	report := filepath.Join(dir, "reports", "out.xml")
	out, code = run(t, bin, dir, "run", "api", "--env", "ci", "--var", "baseUrl="+srv.URL, "--var", "API_TOKEN=wrong-token", "--reporter", "junit", "--output", report)
	if code != 1 {
		t.Fatalf("exit %d, want 1\n%s", code, out)
	}
	data, err := os.ReadFile(report)
	if err != nil {
		t.Fatal(err)
	}
	var j junit
	if err := xml.Unmarshal(data, &j); err != nil {
		t.Fatalf("junit: %v\n%s", err, data)
	}
	if j.Tests != 4 || j.Failures != 1 {
		t.Fatalf("junit tests=%d failures=%d\n%s", j.Tests, j.Failures, data)
	}
	if strings.Contains(string(data), "wrong-token") || strings.Contains(out, "wrong-token") {
		t.Fatal("--var value leaked into output")
	}

	// Without --env, {{who}} is unresolved: that request fails without being sent.
	sawAuth.Set("")
	out, code = run(t, bin, dir, "run", "--var", "baseUrl="+srv.URL, "--reporter", "json")
	if code != 1 || sawAuth.Get() != "" || !strings.Contains(out, "unresolved: {{who}}") {
		t.Fatalf("exit %d sawAuth=%q\n%s", code, sawAuth.Get(), out)
	}
	if strings.Contains(out, e2eSecret) {
		t.Fatal("secret leaked in json output")
	}

	// Host pinning: srv is not allowed, nothing is sent.
	out, code = run(t, bin, dir, "run", "api/health.json", "--var", "baseUrl="+srv.URL, "--allow-host", "https://api.example.com")
	if code != 1 || !strings.Contains(out, "not in --allow-host") {
		t.Fatalf("exit %d\n%s", code, out)
	}
	out, code = run(t, bin, dir, "run", "api/health.json", "--var", "baseUrl="+srv.URL, "--allow-host", srv.URL)
	if code != 0 {
		t.Fatalf("pinned to own host: exit %d\n%s", code, out)
	}

	// Usage / config errors -> 2.
	for _, args := range [][]string{
		{"run", "--reporter", "xml"},
		{"run", "does-not-exist"},
		{"run", "--env", "nope", "--var", "baseUrl=" + srv.URL},
		{"run", "--allow-host", "not a url"},
		{"bogus"},
		{"run", "a", "b"},
	} {
		if out, code := run(t, bin, dir, args...); code != 2 {
			t.Errorf("%v: exit %d, want 2\n%s", args, code, out)
		}
	}
	if out, code := run(t, bin, dir, "--version"); code != 0 || !strings.HasPrefix(out, "plainwire ") {
		t.Errorf("--version: %d %q", code, out)
	}
	if out, code := run(t, bin, dir, "run", "--help"); code != 0 || !strings.Contains(out, "Variable precedence") {
		t.Errorf("run --help: %d %q", code, out)
	}
}
