package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func write(t *testing.T, p, s string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
		t.Fatal(err)
	}
}

const secret = "sk-live-SUPERSECRET-123"

// workspace: echo server on loopback, .env secret, one env with a secret name.
func setup(t *testing.T, handler http.HandlerFunc) (*Tools, string, *httptest.Server) {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	root := t.TempDir()
	api := filepath.Join(root, "plainwire")
	write(t, filepath.Join(root, ".env"), "TOKEN="+secret+"\n")
	write(t, filepath.Join(api, "environments.json"), `{"kind":"environments","version":1,"environments":{"dev":{"baseUrl":"`+srv.URL+`","apiKey":"envkey-ABCDEF"}}}`)
	write(t, filepath.Join(api, "echo.json"), `{"kind":"request","name":"echo","method":"GET","url":"{{baseUrl}}/echo","headers":[{"name":"Authorization","value":"Bearer {{TOKEN}}"},{"name":"X-Api-Key","value":"{{apiKey}}"}]}`)
	write(t, filepath.Join(api, "remote.json"), `{"kind":"request","name":"remote","method":"GET","url":"http://example.invalid/x"}`)
	tools := NewTools(Config{Root: root, APIDir: api, Env: "dev", Version: "test"})
	return tools, root, srv
}

func echo(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Session-Token", "srv-session-zzz")
	_ = json.NewEncoder(w).Encode(map[string]string{"auth": r.Header.Get("Authorization"), "key": r.Header.Get("X-Api-Key")})
}

func call(t *testing.T, tl *Tools, name string, args map[string]any) (string, bool) {
	t.Helper()
	return tl.Call(context.Background(), name, args)
}

func TestToolsListAndEnvironmentsMasked(t *testing.T) {
	tl, _, _ := setup(t, echo)
	out, isErr := call(t, tl, "list_requests", nil)
	if isErr || !strings.Contains(out, `"path": "echo.json"`) || !strings.Contains(out, `"path": "remote.json"`) || strings.Contains(out, "environments.json") {
		t.Fatalf("list_requests: %v %s", isErr, out)
	}
	out, _ = call(t, tl, "get_environments", nil)
	if strings.Contains(out, "envkey-ABCDEF") || strings.Contains(out, secret) || !strings.Contains(out, `"apiKey": "****"`) || !strings.Contains(out, "TOKEN") {
		t.Fatalf("get_environments leaks or misses: %s", out)
	}
}

func TestRunRequestMasksSecretsEverywhere(t *testing.T) {
	tl, _, _ := setup(t, echo)
	out, isErr := call(t, tl, "run_request", map[string]any{"path": "echo.json"})
	if isErr || !strings.Contains(out, `"status": 200`) || !strings.Contains(out, `"sent": true`) {
		t.Fatalf("run_request: %v %s", isErr, out)
	}
	for _, leak := range []string{secret, "envkey-ABCDEF", "srv-session-zzz"} {
		if strings.Contains(out, leak) {
			t.Fatalf("leaked %q: %s", leak, out)
		}
	}
	// The body echoed the secret back: it must be masked, not removed.
	if !strings.Contains(out, `\"auth\":\"****\"`) {
		t.Fatalf("echoed auth not masked in body: %s", out)
	}
}

func TestHostGateRefusesNonLoopback(t *testing.T) {
	tl, _, _ := setup(t, echo)
	out, _ := call(t, tl, "run_request", map[string]any{"path": "remote.json"})
	if !strings.Contains(out, `"sent": false`) || !strings.Contains(out, "not allowed for MCP") {
		t.Fatalf("expected host gate refusal: %s", out)
	}
}

func TestHostGateAllowlistFromMcpJSON(t *testing.T) {
	tl, root, _ := setup(t, echo)
	write(t, filepath.Join(root, ".plainwire", "mcp.json"), `{"allowedHosts":["http://example.invalid","not a url"]}`)
	if got := tl.AllowedOrigins(); len(got) != 1 || got[0] != "http://example.invalid" {
		t.Fatalf("origins: %v", got)
	}
	out, _ := call(t, tl, "run_request", map[string]any{"path": "remote.json"})
	if strings.Contains(out, "not allowed for MCP") {
		t.Fatalf("allowlisted host was gated: %s", out)
	}
}

func TestHostGateEveryRedirectHop(t *testing.T) {
	var hit bool
	tl, root, srv := setup(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/go" {
			http.Redirect(w, r, "http://example.invalid/stolen", http.StatusFound)
			return
		}
		hit = true
	})
	write(t, filepath.Join(root, "plainwire", "redir.json"), `{"kind":"request","name":"redir","method":"GET","url":"`+srv.URL+`/go"}`)
	out, _ := call(t, tl, "run_request", map[string]any{"path": "redir.json"})
	if !strings.Contains(out, "not allowed for MCP") || hit {
		t.Fatalf("redirect hop not gated: %s", out)
	}
}

func TestPathsConfinedToRequestsFolder(t *testing.T) {
	tl, root, _ := setup(t, echo)
	write(t, filepath.Join(root, "outside.json"), `{"kind":"request","name":"o","method":"GET","url":"http://127.0.0.1:1/"}`)
	_ = os.Symlink(filepath.Join(root, "outside.json"), filepath.Join(root, "plainwire", "link.json"))
	for _, p := range []any{"../outside.json", "/etc/passwd", "link.json", "environments.json", "", 42} {
		out, isErr := call(t, tl, "run_request", map[string]any{"path": p})
		if !isErr {
			t.Fatalf("path %v accepted: %s", p, out)
		}
	}
	if out, isErr := call(t, tl, "run_collection", map[string]any{"folder": ".."}); !isErr {
		t.Fatalf("folder .. accepted: %s", out)
	}
	out, _ := call(t, tl, "list_requests", nil)
	if strings.Contains(out, "link.json") {
		t.Fatalf("symlink escaping the folder was listed: %s", out)
	}
}

func TestRunCollectionAndErrorsRedacted(t *testing.T) {
	tl, _, _ := setup(t, echo)
	out, isErr := call(t, tl, "run_collection", nil)
	if isErr || !strings.Contains(out, `"passed": 1`) || !strings.Contains(out, `"failed": 1`) || strings.Contains(out, secret) {
		t.Fatalf("run_collection: %v %s", isErr, out)
	}
	out, isErr = call(t, tl, "run_request", map[string]any{"path": "echo.json", "environment": secret})
	if !isErr || strings.Contains(out, secret) {
		t.Fatalf("error text not redacted: %s", out)
	}
	if out, isErr = call(t, tl, "import", map[string]any{"path": "x.json"}); !isErr || !strings.Contains(out, "not available in the Go CLI") {
		t.Fatalf("import: %s", out)
	}
}

func TestJSONRPCServe(t *testing.T) {
	tl, _, _ := setup(t, echo)
	in := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"run_request","arguments":{"path":"echo.json"}}}`,
		`not json`,
		`{"jsonrpc":"2.0","id":"x","method":"nope"}`,
	}, "\n") + "\n"
	var out bytes.Buffer
	if err := tl.Serve(context.Background(), strings.NewReader(in), &out); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 5 {
		t.Fatalf("want 5 replies (notification has none), got %d: %s", len(lines), out.String())
	}
	if !strings.Contains(lines[0], `"protocolVersion":"2025-03-26"`) || !strings.Contains(lines[1], `"run_collection"`) || strings.Contains(lines[1], `"import"`) {
		t.Fatalf("init/list: %s\n%s", lines[0], lines[1])
	}
	if !strings.Contains(lines[2], `"isError":false`) || strings.Contains(lines[2], secret) {
		t.Fatalf("call: %s", lines[2])
	}
	if !strings.Contains(lines[3], "-32700") || !strings.Contains(lines[4], "-32601") || !strings.Contains(lines[4], `"id":"x"`) {
		t.Fatalf("errors: %s\n%s", lines[3], lines[4])
	}
}

func TestFolderSettingsInherited(t *testing.T) {
	var got http.Header
	tl, root, srv := setup(t, func(w http.ResponseWriter, r *http.Request) { got = r.Header.Clone() })
	write(t, filepath.Join(root, "plainwire", "_folder.json"), `{"kind":"folder","headers":[{"name":"X-Tenant","value":"acme"}],"auth":{"type":"bearer","token":"{{TOKEN}}"}}`)
	write(t, filepath.Join(root, "plainwire", "inh.json"), `{"kind":"request","name":"inh","method":"GET","url":"`+srv.URL+`/i","auth":{"type":"inherit"}}`)
	out, isErr := call(t, tl, "run_request", map[string]any{"path": "inh.json"})
	if isErr || got.Get("X-Tenant") != "acme" || got.Get("Authorization") != "Bearer "+secret || strings.Contains(out, secret) {
		t.Fatalf("inherit: %v %v %s", isErr, got, out)
	}
	if lst, _ := call(t, tl, "list_requests", nil); strings.Contains(lst, "_folder") {
		t.Fatalf("_folder.json listed: %s", lst)
	}
}

// Streaming requests are not connected by the CLI MCP server; the error points
// agents at the extension's stream tools and never connects.
func TestStreamingRequestsPointToExtension(t *testing.T) {
	tl, root, _ := setup(t, echo)
	write(t, filepath.Join(root, "plainwire", "ws.json"), `{"kind":"request","name":"ws","method":"GET","protocol":"websocket","url":"ws://127.0.0.1:1/?t={{TOKEN}}"}`)
	out, isErr := call(t, tl, "run_request", map[string]any{"path": "ws.json"})
	if !isErr || !strings.Contains(out, "open_stream") || !strings.Contains(out, "websocket requests are not supported by the CLI MCP server") {
		t.Fatalf("want a pointer to the extension's stream tools, got %v %s", isErr, out)
	}
	if strings.Contains(out, secret) {
		t.Fatalf("secret leaked: %s", out)
	}
}
