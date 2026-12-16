// Package mcp implements "plainwire mcp": a Model Context Protocol server
// over stdio (newline-delimited JSON-RPC 2.0), the Go twin of the extension's
// src/mcp/server.ts and src/mcp/tools.ts. No SDK dependency.
//
// Security model (same as the extension):
//   - Paths: request and folder paths are resolved (symlinks too) and must stay
//     inside the requests folder. environments.json is never runnable.
//   - Host gate: every outgoing hop (request, OAuth2 token, each redirect) is
//     checked right before it is sent. Allowed: localhost, 127.0.0.1, [::1],
//     plus origins in <workspace>/.plainwire/mcp.json "allowedHosts" or
//     --allow-host. No tool can change the list.
//   - Secrets: every .env value, every environment value whose name looks
//     secret, and literal auth values from request files are registered in a
//     redactor; the final serialized text of EVERY tool result, errors
//     included, is redacted. Sensitive headers are masked by name.
//
// Tools: list_requests, get_environments, run_request, run_collection. There
// is no "import" tool: the importers live only in the extension.
package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/build"
	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/model"
	"github.com/Shuraim66/plainwire/cli/internal/oauth2"
	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

// Config for the server.
type Config struct {
	Root       string // workspace root (.env files, .plainwire/mcp.json)
	APIDir     string // requests folder (environments.json lives here)
	Env        string // default environment name
	AllowHosts []string
	Timeout    time.Duration
	Version    string
	// RunOptions, when set, adjusts runner options before each run (tests: Transport).
	RunOptions func(*runner.Options)
}

// ToolError is a user-facing tool failure.
type ToolError struct{ msg string }

func (e *ToolError) Error() string { return e.msg }

func toolErr(f string, a ...any) error { return &ToolError{fmt.Sprintf(f, a...)} }

const maxBodyOut = 64 * 1024

// Tools holds the per-server state: redactor and OAuth2 token cache.
type Tools struct {
	cfg    Config
	red    *runner.Redactor
	tokens *oauth2.Cache
	mu     sync.Mutex
}

// NewTools returns the tool set for cfg.
func NewTools(cfg Config) *Tools {
	if cfg.Timeout <= 0 {
		cfg.Timeout = 30 * time.Second
	}
	return &Tools{cfg: cfg, red: runner.NewRedactor(), tokens: oauth2.NewCache()}
}

// Redactor exposes the redactor (tests).
func (t *Tools) Redactor() *runner.Redactor { return t.red }

// ---------- configuration ----------

// AllowedOrigins: --allow-host plus .plainwire/mcp.json "allowedHosts". Invalid entries are ignored.
func (t *Tools) AllowedOrigins() []string {
	var raw []string
	raw = append(raw, t.cfg.AllowHosts...)
	if data, err := os.ReadFile(filepath.Join(t.cfg.Root, ".plainwire", "mcp.json")); err == nil {
		var j struct {
			AllowedHosts []any `json:"allowedHosts"`
		}
		if json.Unmarshal(data, &j) == nil {
			for _, h := range j.AllowedHosts {
				if s, ok := h.(string); ok {
					raw = append(raw, s)
				}
			}
		}
	}
	var out []string
	for _, h := range raw {
		if _, err := runner.NewHostPolicy([]string{h}); err == nil {
			out = append(out, strings.TrimRight(strings.TrimSpace(h), "/"))
		}
	}
	return out
}

func (t *Tools) hostPolicy() *runner.HostPolicy {
	p, _ := runner.NewStrictHostPolicy(t.AllowedOrigins()) // entries were validated
	return p
}

var dotenvName = regexp.MustCompile(`^\.env(\.[A-Za-z0-9_.-]+)?$`)

func (t *Tools) dotenv(name string) model.VarMap {
	if !dotenvName.MatchString(name) || strings.Contains(name, "..") {
		return nil
	}
	data, err := os.ReadFile(filepath.Join(t.cfg.Root, name))
	if err != nil {
		return nil
	}
	return model.ParseDotenv(string(data))
}

func (t *Tools) envFile() model.Environments {
	data, err := os.ReadFile(filepath.Join(t.cfg.APIDir, "environments.json"))
	if err != nil {
		return nil
	}
	envs, err := model.ParseEnvironments(data)
	if err != nil {
		return nil
	}
	return envs
}

// RegisterSecrets registers every secret-looking value we can know about. Called before every tool.
func (t *Tools) RegisterSecrets() {
	if ents, err := os.ReadDir(t.cfg.Root); err == nil {
		for _, e := range ents {
			if dotenvName.MatchString(e.Name()) {
				t.red.AddMap(t.dotenv(e.Name()), false)
			}
		}
	}
	for _, env := range t.envFile() {
		t.red.AddMap(env, true)
	}
}

func (t *Tools) addSecret(v string) {
	if v == "" {
		return
	}
	t.red.Add(v)
	if b, err := json.Marshal(v); err == nil {
		if j := string(b[1 : len(b)-1]); j != v {
			t.red.Add(j)
		}
	}
}

// Maps: .env.<env> > environments.json[env] > .env > dynamic vars (extension order).
func (t *Tools) Maps(envName string) ([]model.VarMap, error) {
	if envName == "" {
		envName = t.cfg.Env
	}
	var maps []model.VarMap
	if envName != "" {
		envs := t.envFile()
		em, ok := envs[envName]
		if !ok || strings.ContainsAny(envName, `/\`) {
			return nil, toolErr("Unknown environment %q.", envName)
		}
		if m := t.dotenv(".env." + envName); m != nil {
			maps = append(maps, m)
		}
		maps = append(maps, em)
	}
	if m := t.dotenv(".env"); m != nil {
		maps = append(maps, m)
	}
	return append(maps, model.DynamicVars), nil
}

// ---------- paths ----------

func real(p string) string {
	abs, err := filepath.Abs(p)
	if err != nil {
		abs = p
	}
	if r, err := filepath.EvalSymlinks(abs); err == nil {
		return r
	}
	return filepath.Clean(abs)
}

func inside(parent, child string) bool {
	rel, err := filepath.Rel(parent, child)
	return err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

func (t *Tools) inAPI(v any, what string) (string, error) {
	rel, ok := v.(string)
	if !ok || strings.TrimSpace(rel) == "" {
		return "", toolErr("%s is required (a path relative to the requests folder).", what)
	}
	if filepath.IsAbs(rel) || strings.ContainsRune(rel, 0) {
		return "", toolErr("%s must be relative to the requests folder.", what)
	}
	api := real(t.cfg.APIDir)
	p := real(filepath.Join(api, filepath.FromSlash(rel)))
	if p != api && !inside(api, p) {
		return "", toolErr("%s is outside the requests folder.", what)
	}
	return p, nil
}

func (t *Tools) items(dir string) ([]discover.Item, error) {
	all, err := discover.Discover(dir)
	if err != nil {
		return nil, toolErr("cannot read %s: %v", filepath.Base(dir), err)
	}
	api := real(t.cfg.APIDir)
	var out []discover.Item
	for _, it := range all {
		// A symlinked file or folder could point outside the requests folder: never listed or run.
		f := real(it.File)
		if !inside(api, f) || filepath.Base(f) == "environments.json" {
			continue
		}
		rel, _ := filepath.Rel(api, f)
		it.Label = filepath.ToSlash(rel)
		out = append(out, it)
	}
	discover.ApplyFolderSettings(out, api)
	return out, nil
}

func (t *Tools) registerAuth(req *model.Request, maps []model.VarMap) {
	if req == nil {
		return
	}
	sub := func(s string) {
		if s != "" {
			v, _ := model.Substitute(s, maps)
			t.addSecret(v)
		}
	}
	a := req.Auth
	sub(a.Username) // usernames are not secret in general, but the extension masks every auth value
	sub(a.Password)
	sub(a.Token)
	if o := a.OAuth2; o != nil {
		sub(o.ClientID)
		sub(o.ClientSecret)
	}
	if w := a.AWS; w != nil {
		sub(w.AccessKeyID)
		sub(w.SecretAccessKey)
		sub(w.SessionToken)
	}
	for _, h := range req.Headers {
		if sensitiveHeader(h.Name) {
			sub(h.Value)
		}
	}
}

var sensitiveHeaderRE = regexp.MustCompile(`(?i)^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token)$|token|secret|key|session`)

func sensitiveHeader(name string) bool { return sensitiveHeaderRE.MatchString(name) }

func (t *Tools) options(maps []model.VarMap) runner.Options {
	o := runner.Options{
		Maps: maps, Redactor: t.red, Timeout: t.cfg.Timeout, Hosts: t.hostPolicy(), Tokens: t.tokens,
		UserAgent: "plainwire-cli/" + t.cfg.Version + " (mcp)", ReadFile: build.NewFileReader(t.cfg.Root, false),
	}
	if t.cfg.RunOptions != nil {
		t.cfg.RunOptions(&o)
	}
	return o
}

// ---------- tools ----------

type listed struct {
	Path     string `json:"path"`
	Name     string `json:"name"`
	Method   string `json:"method"`
	Protocol string `json:"protocol"`
	URL      string `json:"url"`
	Error    string `json:"error,omitempty"`
}

func (t *Tools) listRequests() (any, error) {
	if st, err := os.Stat(t.cfg.APIDir); err != nil || !st.IsDir() {
		return []listed{}, nil
	}
	items, err := t.items(t.cfg.APIDir)
	if err != nil {
		return nil, err
	}
	out := []listed{}
	for _, it := range items {
		l := listed{Path: it.Label, Name: it.Name, Error: it.LoadError, Protocol: "http"}
		if r := it.Request; r != nil {
			l.Method, l.URL = r.Method, r.URL
			if r.Protocol != "" {
				l.Protocol = r.Protocol
			}
		}
		out = append(out, l)
	}
	return out, nil
}

func (t *Tools) getEnvironments() (any, error) {
	type envOut struct {
		Name      string            `json:"name"`
		Variables map[string]string `json:"variables"`
	}
	envs := t.envFile()
	names := make([]string, 0, len(envs))
	for n := range envs {
		names = append(names, n)
	}
	sort.Strings(names)
	list := []envOut{}
	for _, n := range names {
		vars := map[string]string{}
		for k, v := range envs[n] {
			if model.LooksSecret(k) {
				v = runner.Mask
			}
			vars[k] = v
		}
		list = append(list, envOut{n, vars})
	}
	var keys []string
	for k := range t.dotenv(".env") {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var active any
	if t.cfg.Env != "" {
		active = t.cfg.Env
	}
	return map[string]any{
		"active": active, "environments": list,
		"dotenv": ".env values are secrets and are never shown; their names: " + strings.Join(keys, ", "),
	}, nil
}

type shapedResponse struct {
	Status      int         `json:"status"`
	TimeMs      int64       `json:"timeMs"`
	SizeBytes   int64       `json:"sizeBytes"`
	ContentType string      `json:"contentType,omitempty"`
	Headers     [][2]string `json:"headers"`
	Body        string      `json:"body"`
}

func (t *Tools) shape(r runner.Result) *shapedResponse {
	if !r.Sent {
		return nil
	}
	s := &shapedResponse{Status: r.Status, TimeMs: r.Duration.Milliseconds(), SizeBytes: r.Size, ContentType: r.ContentType, Headers: [][2]string{}}
	for _, h := range r.ResponseHeaders {
		v := h.Value
		if sensitiveHeader(h.Name) {
			v = runner.Mask
		}
		s.Headers = append(s.Headers, [2]string{h.Name, v})
	}
	switch {
	case !isText(r.ContentType, r.Body):
		s.Body = "(binary body not shown)"
	case len(r.Body) > maxBodyOut:
		s.Body = string(r.Body[:maxBodyOut]) + "\n... (truncated for MCP)"
	default:
		s.Body = string(r.Body)
	}
	return s
}

func isText(ct string, b []byte) bool {
	ct = strings.ToLower(ct)
	if strings.HasPrefix(ct, "text/") || strings.Contains(ct, "json") || strings.Contains(ct, "xml") || strings.Contains(ct, "javascript") || strings.Contains(ct, "x-www-form-urlencoded") {
		return true
	}
	if ct != "" {
		return false
	}
	for _, c := range b[:min(len(b), 512)] {
		if c == 0 {
			return false
		}
	}
	return true
}

func strArg(args map[string]any, k string) string {
	s, _ := args[k].(string)
	return s
}

func (t *Tools) runRequest(ctx context.Context, args map[string]any) (any, error) {
	file, err := t.inAPI(args["path"], "path")
	if err != nil {
		return nil, err
	}
	if filepath.Base(file) == "environments.json" || !strings.HasSuffix(file, ".json") {
		return nil, toolErr("path must be a request .json file.")
	}
	items, err := t.items(file)
	if err != nil || len(items) != 1 {
		return nil, toolErr("Not a Plainwire request (missing \"kind\": \"request\").")
	}
	it := items[0]
	if it.LoadError != "" {
		return nil, toolErr("Not a Plainwire request: %s", it.LoadError)
	}
	if p := it.Request.Protocol; p != "" && p != "http" && p != "graphql" {
		return nil, toolErr("%s requests are not supported by the CLI MCP server (HTTP and GraphQL only). The VS Code extension's MCP server (Set up MCP) has open_stream / stream_send / stream_read / stream_close for WebSocket, SSE, Socket.IO and gRPC.", p)
	}
	maps, err := t.Maps(strArg(args, "environment"))
	if err != nil {
		return nil, err
	}
	t.registerAuth(it.Request, maps)
	o := t.options(maps)
	o.KeepBody = true
	s := runner.Run(ctx, items, o)
	r := s.Results[0]
	out := map[string]any{"sent": r.Sent, "method": r.Method, "url": r.URL, "passed": r.Passed, "expected": r.Expected}
	if resp := t.shape(r); resp != nil {
		out["response"] = resp
	}
	if r.Reason != "" {
		out["message"] = r.Reason
	}
	if len(r.Assertions) > 0 {
		out["assertions"] = r.Assertions
	}
	if r.Warning != "" {
		out["warning"] = r.Warning
	}
	return out, nil
}

func (t *Tools) runCollection(ctx context.Context, args map[string]any) (any, error) {
	dir := real(t.cfg.APIDir)
	if f := args["folder"]; f != nil && f != "" && f != "." {
		var err error
		if dir, err = t.inAPI(f, "folder"); err != nil {
			return nil, err
		}
	}
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return nil, toolErr("folder not found.")
	}
	items, err := t.items(dir)
	if err != nil {
		return nil, err
	}
	maps, err := t.Maps(strArg(args, "environment"))
	if err != nil {
		return nil, err
	}
	for _, it := range items {
		t.registerAuth(it.Request, maps)
	}
	s := runner.Run(ctx, items, t.options(maps))
	type row struct {
		Path     string `json:"path"`
		Method   string `json:"method"`
		URL      string `json:"url"`
		Status   int    `json:"status"`
		Expected string `json:"expected"`
		Passed   bool   `json:"passed"`
		Skipped  bool   `json:"skipped,omitempty"`
		TimeMs   int64  `json:"timeMs"`
		Message  string `json:"message,omitempty"`
		Warning  string `json:"warning,omitempty"`
	}
	rows := []row{}
	for _, r := range s.Results {
		rows = append(rows, row{r.Label, r.Method, r.URL, r.Status, r.Expected, r.Passed, r.Skipped, r.Duration.Milliseconds(), r.Reason, r.Warning})
	}
	return map[string]any{"passed": s.Passed, "failed": s.Failed, "skipped": s.Skipped, "totalMs": s.Duration.Milliseconds(), "results": rows}, nil
}

// Call runs a tool and returns redacted text. Never panics on bad input.
func (t *Tools) Call(ctx context.Context, name string, args map[string]any) (text string, isError bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.RegisterSecrets()
	var out any
	var err error
	switch name {
	case "list_requests":
		out, err = t.listRequests()
	case "get_environments":
		out, err = t.getEnvironments()
	case "run_request":
		out, err = t.runRequest(ctx, args)
	case "run_collection":
		out, err = t.runCollection(ctx, args)
	case "import":
		err = toolErr("import is not available in the Go CLI (the importers live in the VS Code extension). Use the extension's MCP server or its Import command.")
	default:
		err = toolErr("Unknown tool %q.", name)
	}
	if err != nil {
		isError = true
		out = map[string]string{"error": err.Error()}
	}
	b, _ := json.MarshalIndent(out, "", "  ")
	return t.red.Redact(string(b)), isError
}

// ToolDefs mirrors TOOL_DEFS in src/mcp/tools.ts, without import.
var ToolDefs = []map[string]any{
	{"name": "list_requests", "description": "List saved Plainwire requests (path, name, method, protocol, URL template). Never includes secrets.", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{}, "additionalProperties": false}},
	{"name": "get_environments", "description": "List environments and their variables. Secret values are masked.", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{}, "additionalProperties": false}},
	{"name": "run_request", "description": "Send one saved HTTP/GraphQL request and return the response (secrets masked). Only loopback and allowlisted hosts are contacted. Pre/post scripts are not run by the Go CLI.", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{"path": map[string]any{"type": "string", "description": "Request file path from list_requests"}, "environment": map[string]any{"type": "string"}}, "required": []string{"path"}, "additionalProperties": false}},
	{"name": "run_collection", "description": "Run every request in a folder (default: all) with assertions; returns pass/fail per request.", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{"folder": map[string]any{"type": "string", "description": "Folder relative to the requests folder"}, "environment": map[string]any{"type": "string"}}, "additionalProperties": false}},
}

// ---------- JSON-RPC server ----------

var protocols = []string{"2025-06-18", "2025-03-26", "2024-11-05"}

type msg struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  *string         `json:"method"`
	Params  map[string]any  `json:"params"`
}

// Handle answers one message; nil means no reply (notification).
func (t *Tools) Handle(ctx context.Context, line []byte) []byte {
	var m msg
	if err := json.Unmarshal(line, &m); err != nil {
		return marshal(map[string]any{"jsonrpc": "2.0", "id": nil, "error": map[string]any{"code": -32700, "message": "Parse error"}})
	}
	var id any = nil
	if len(m.ID) > 0 {
		id = m.ID
	}
	fail := func(code int, message string) []byte {
		return marshal(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": message}})
	}
	if m.JSONRPC != "2.0" || m.Method == nil {
		return fail(-32600, "Invalid request")
	}
	notification := len(m.ID) == 0
	reply := func(result any) []byte {
		if notification {
			return nil
		}
		return marshal(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
	}
	switch *m.Method {
	case "initialize":
		want, _ := m.Params["protocolVersion"].(string)
		pv := protocols[0]
		for _, p := range protocols {
			if p == want {
				pv = want
			}
		}
		return reply(map[string]any{"protocolVersion": pv, "capabilities": map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo":   map[string]any{"name": "plainwire", "version": t.cfg.Version},
			"instructions": "Plainwire API requests in this workspace (Go CLI). Secrets are masked; only loopback and allowlisted hosts are contacted."})
	case "ping":
		return reply(map[string]any{})
	case "tools/list":
		return reply(map[string]any{"tools": ToolDefs})
	case "tools/call":
		name, _ := m.Params["name"].(string)
		args, _ := m.Params["arguments"].(map[string]any)
		if args == nil {
			args = map[string]any{}
		}
		text, isErr := t.Call(ctx, name, args)
		return reply(map[string]any{"content": []map[string]any{{"type": "text", "text": text}}, "isError": isErr})
	default:
		if notification {
			return nil
		}
		return fail(-32601, "Method not found: "+t.red.Redact(*m.Method))
	}
}

func marshal(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

// Serve reads newline-delimited JSON-RPC from in and writes replies to out,
// one at a time in order, until in ends.
func (t *Tools) Serve(ctx context.Context, in io.Reader, out io.Writer) error {
	sc := bufio.NewScanner(in)
	sc.Buffer(make([]byte, 64*1024), 10*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		if r := t.Handle(ctx, []byte(line)); r != nil {
			if _, err := out.Write(append(r, '\n')); err != nil {
				return err
			}
		}
	}
	if err := sc.Err(); err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	return nil
}
