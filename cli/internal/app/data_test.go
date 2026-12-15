package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRunWithDataParallelReports(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/u/bob" {
			w.WriteHeader(404)
		}
		fmt.Fprint(w, "ok")
	}))
	defer srv.Close()
	dir := t.TempDir()
	write(t, filepath.Join(dir, "api", "get-user.json"), `{"kind":"request","version":1,"name":"get user","method":"GET","url":"{{base}}/u/{{user}}","headers":[{"name":"X-Pw","value":"{{password}}"}],"expect":{"status":200}}`)
	write(t, filepath.Join(dir, "users.csv"), "user,password\nada,secret-PW-1\nbob,secret-PW-2\n")
	run := func(args ...string) (int, string, string) {
		var out, errb bytes.Buffer
		code := Main(append([]string{"run", "api", "--var", "base=" + srv.URL, "--data", "users.csv"}, args...), Env{Stdout: &out, Stderr: &errb, Getwd: func() (string, error) { return dir, nil }})
		return code, out.String(), errb.String()
	}
	code, out, errs := run("--parallel", "2")
	if code != ExitFailed || !strings.Contains(out, "#1 get user") || !strings.Contains(out, "#2 get user") || !strings.Contains(out, "1 passed, 1 failed") {
		t.Fatalf("table: exit %d\n%s\n%s", code, out, errs)
	}
	code, out, _ = run("--reporter", "json", "--iterations", "3")
	var rep struct {
		Iterations int    `json:"iterations"`
		DataFile   string `json:"dataFile"`
		Results    []struct {
			Iteration int    `json:"iteration"`
			URL       string `json:"url"`
		} `json:"results"`
	}
	if err := json.Unmarshal([]byte(out), &rep); err != nil || code != ExitFailed {
		t.Fatalf("json: %v %d %s", err, code, out)
	}
	if rep.Iterations != 3 || rep.DataFile != "users.csv" || len(rep.Results) != 3 || rep.Results[2].Iteration != 3 || !strings.HasSuffix(rep.Results[2].URL, "/u/ada") {
		t.Fatalf("json report %+v", rep)
	}
	htmlPath := filepath.Join(dir, "out", "report.html")
	code, _, errs = run("--reporter", "html", "--output", htmlPath, "--parallel", "2")
	b, err := os.ReadFile(htmlPath)
	if err != nil || code != ExitFailed || !strings.Contains(errs, "report written to") {
		t.Fatalf("html: %v %d %s", err, code, errs)
	}
	h := string(b)
	if !strings.Contains(h, "2 iterations &middot; 2 in parallel &middot; data users.csv") || strings.Contains(h, "secret-PW") || strings.Contains(h, "<script") {
		t.Fatalf("html report:\n%s", h)
	}
	for _, bad := range [][]string{{"--parallel", "17"}, {"--iterations", "-1"}, {"--data", "nope.csv"}} {
		if code, _, _ := run(bad...); code != ExitUsage {
			t.Fatalf("%v: exit %d", bad, code)
		}
	}
}
