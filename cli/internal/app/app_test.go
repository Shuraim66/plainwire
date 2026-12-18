package app

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/model"
	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

func write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

const req = `{"kind":"request","version":1,"name":"r","method":"GET","url":"http://localhost/{{a}}/{{b}}/{{c}}/{{d}}/{{e}}"}`

// capture runs Main with a fake runner and returns the maps it was given.
func capture(t *testing.T, dir string, getenv func(string) string, args ...string) ([]model.VarMap, int, string) {
	t.Helper()
	var got []model.VarMap
	var stdout, stderr bytes.Buffer
	code := Main(args, Env{
		Stdout: &stdout, Stderr: &stderr, Getenv: getenv,
		Getwd: func() (string, error) { return dir, nil },
		Run: func(_ context.Context, items []discover.Item, o runner.Options) runner.Summary {
			got = o.Maps
			return runner.Summary{Results: []runner.Result{{Passed: true}}, Passed: 1}
		},
	})
	return got, code, stdout.String() + stderr.String()
}

func resolve(maps []model.VarMap, s string) string {
	out, _ := model.Substitute(s, maps)
	return out
}

func TestVariablePrecedence(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "plainwire", "r.json"), req)
	write(t, filepath.Join(dir, "plainwire", "environments.json"), `{"kind":"environments","version":1,"environments":{"dev":{"a":"envjson","b":"envjson","c":"envjson"}}}`)
	write(t, filepath.Join(dir, ".env.dev"), "a=dotenvdev\nb=dotenvdev\n")
	write(t, filepath.Join(dir, ".env"), "a=dotenv\nb=dotenv\nc=dotenv\nd=dotenv\n")
	getenv := func(k string) string {
		return map[string]string{"a": "os", "e": "os-e"}[k]
	}
	maps, code, out := capture(t, dir, getenv, "run", "--env", "dev", "--var", "a=cli")
	if code != 0 {
		t.Fatalf("exit %d: %s", code, out)
	}
	if got := resolve(maps, "{{a}} {{b}} {{c}} {{d}} {{e}}"); got != "cli dotenvdev envjson dotenv {{e}}" {
		t.Fatalf("precedence: %q", got)
	}
	// Process env is only read when named, and sits just below --var.
	maps, _, _ = capture(t, dir, getenv, "run", "--env", "dev", "--var-from-env", "a", "--var-from-env", "e")
	if got := resolve(maps, "{{a}} {{e}}"); got != "os os-e" {
		t.Fatalf("var-from-env: %q", got)
	}
	// Without --env only .env applies.
	maps, _, _ = capture(t, dir, getenv, "run")
	if got := resolve(maps, "{{a}} {{c}}"); got != "dotenv dotenv" {
		t.Fatalf("no env: %q", got)
	}
}

func TestConfigErrorsExit2(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "plainwire", "r.json"), req)
	none := func(string) string { return "" }
	for _, args := range [][]string{
		{"run", "--var-from-env", "MISSING"},
		{"run", "--var", "novalue"},
		{"run", "--env", "../x"},
		{"run", "--env", "dev"}, // no environments.json
		{"run", "--timeout", "0s"},
		{"run", "--reporter", "xml"},
		{"run", "empty"},
	} {
		if _, code, out := capture(t, dir, none, args...); code != ExitUsage {
			t.Errorf("%v: exit %d want 2: %s", args, code, out)
		}
	}
}

func TestSecretNotInConfigErrors(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "plainwire", "r.json"), req)
	_, code, out := capture(t, dir, func(string) string { return "" }, "run", "--var", "TOKEN=topsecretvalue", "--var", "=x")
	if code != ExitUsage || strings.Contains(out, "topsecretvalue") {
		t.Fatalf("code %d out %q", code, out)
	}
}

func TestFlagsAfterPath(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "sub", "r.json"), req)
	maps, code, out := capture(t, dir, func(string) string { return "" }, "run", "sub", "--var", "a=1")
	if code != 0 || resolve(maps, "{{a}}") != "1" {
		t.Fatalf("code %d %s", code, out)
	}
}

func TestRedactionPolicy(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "plainwire", "r.json"), req)
	write(t, filepath.Join(dir, ".env"), "plain=dotenv-plain-value\n")
	var red *runner.Redactor
	var stdout, stderr bytes.Buffer
	Main([]string{"run", "--var", "baseUrl=http://visible.example", "--var", "API_TOKEN=hidden-token", "--var-from-env", "CI_X"}, Env{
		Stdout: &stdout, Stderr: &stderr,
		Getenv: func(k string) string { return map[string]string{"CI_X": "os-hidden"}[k] },
		Getwd:  func() (string, error) { return dir, nil },
		Run: func(_ context.Context, _ []discover.Item, o runner.Options) runner.Summary {
			red = o.Redactor
			return runner.Summary{}
		},
	})
	got := red.Redact("http://visible.example hidden-token dotenv-plain-value os-hidden")
	if got != "http://visible.example **** **** ****" {
		t.Fatalf("redaction: %q", got)
	}
}

// Regression: importer names env "Opensearch" and writes secrets to
// .env.opensearch; --env Opensearch must pick them up without a rename.
func TestEnvDotenvCaseMatchesImporter(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "plainwire", "r.json"), req)
	write(t, filepath.Join(dir, "plainwire", "environments.json"), `{"kind":"environments","version":1,"environments":{"Opensearch":{"a":"envjson"}}}`)
	write(t, filepath.Join(dir, ".env.opensearch"), "TOKEN=from-slug\n")
	maps, code, out := capture(t, dir, func(string) string { return "" }, "run", "--env", "Opensearch")
	if code != 0 {
		t.Fatalf("exit %d: %s", code, out)
	}
	if got := resolve(maps, "{{a}} {{TOKEN}}"); got != "envjson from-slug" {
		t.Fatalf("got %q", got)
	}
	if envSlug("My Env 2") != "my-env-2" || envSlug("Opensearch") != "opensearch" {
		t.Fatalf("slug mismatch: %q", envSlug("My Env 2"))
	}
}

func TestTLSOffWarningAndStrictTLS(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "plainwire", "insecure.json"), `{"kind":"request","version":1,"name":"insecure","method":"GET","url":"https://localhost/","settings":{"verifySsl":false}}`)
	_, code, out := capture(t, dir, func(string) string { return "" }, "run")
	if code != 0 || !strings.Contains(out, "WARNING: TLS certificate verification is OFF for 1 request(s)") || !strings.Contains(out, "insecure") {
		t.Fatalf("exit %d: %s", code, out)
	}
	var strict bool
	var stderr bytes.Buffer
	Main([]string{"run", "--strict-tls"}, Env{
		Stdout: &bytes.Buffer{}, Stderr: &stderr, Getenv: func(string) string { return "" },
		Getwd: func() (string, error) { return dir, nil },
		Run: func(_ context.Context, _ []discover.Item, o runner.Options) runner.Summary {
			strict = o.StrictTLS
			return runner.Summary{Results: []runner.Result{{Passed: true}}, Passed: 1}
		},
	})
	if !strict || !strings.Contains(stderr.String(), "--strict-tls: verifying TLS certificates") {
		t.Fatalf("strict not applied: %s", stderr.String())
	}
}

func TestMcpCommandServesStdio(t *testing.T) {
	dir := t.TempDir()
	var out, errb bytes.Buffer
	code := Main([]string{"mcp", "--workspace", dir}, Env{Stdout: &out, Stderr: &errb, Stdin: strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}` + "\n")})
	if code != ExitOK || !strings.Contains(out.String(), "list_requests") || errb.Len() != 0 {
		t.Fatalf("code %d out %s err %s", code, out.String(), errb.String())
	}
	if code := Main([]string{"mcp", "--allow-host", "ftp://x"}, Env{Stdout: &out, Stderr: &errb}); code != ExitUsage {
		t.Fatalf("bad --allow-host accepted")
	}
	if code := Main([]string{"mcp", "--workspace", dir, "--requests-folder", "../x"}, Env{Stdout: &out, Stderr: &errb}); code != ExitUsage {
		t.Fatalf("escaping --requests-folder accepted")
	}
}

func TestFolderBoundary(t *testing.T) {
	root := t.TempDir()
	_ = os.MkdirAll(filepath.Join(root, "plainwire", "users"), 0o755)
	if got := FolderBoundary(filepath.Join(root, "plainwire", "users"), root); got != filepath.Join(root, "plainwire") {
		t.Fatalf("inside requests folder: %s", got)
	}
	if got := FolderBoundary(filepath.Join(root, "elsewhere"), root); got != root {
		t.Fatalf("outside: %s", got)
	}
}
