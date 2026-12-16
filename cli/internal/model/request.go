// Package model mirrors the extension's request file format (version 1),
// environments.json and .env parsing. See src/model/schema.ts,
// src/model/environments.ts and src/model/variables.ts.
package model

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf16"
)

// FormatVersion is the newest request file version this CLI understands.
const FormatVersion = 1

// Methods supported by the format.
var Methods = []string{"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}

// BodyTypes supported by the format.
var BodyTypes = []string{"none", "json", "text", "xml", "form-urlencoded", "form-data", "graphql", "binary"}

// KeyValue is a param, header or form field. Enabled defaults to true.
// File, ContentType and FileName are only used by form-data file fields
// (Value is then the file path).
type KeyValue struct {
	Name        string
	Value       string
	Enabled     bool
	File        bool
	ContentType string
	FileName    string
}

// Body of a request.
type Body struct {
	Type      string
	Content   string
	Variables string
	Form      []KeyValue
	// File is the binary body's file path.
	File string
}

// Auth settings. Type is none, basic, bearer, digest, awsv4 or oauth2.
// digest uses Username/Password.
type Auth struct {
	Type      string
	Username  string
	Password  string
	Token     string
	Prefix    string
	HasPrefix bool
	OAuth2    *OAuth2
	AWS       *AwsV4
}

// AwsV4 is AWS Signature Version 4 (docs/AUTH_SIGV4_DIGEST_MTLS.md).
type AwsV4 struct {
	AccessKeyID     string
	SecretAccessKey string
	SessionToken    string
	Region          string
	Service         string
}

// ClientCert mirrors settings.clientCert: PEM cert+key or a PFX file, an
// optional passphrase and an optional extra CA (added to the system roots).
type ClientCert struct {
	Cert, Key, Pfx, Passphrase, CA string
}

// Problem reports why the client certificate settings cannot be used, or "".
// Checked on send (not on parse), mirroring clientCertProblem in schema.ts.
func (c *ClientCert) Problem() string {
	switch {
	case c.Pfx != "" && (c.Cert != "" || c.Key != ""):
		return "use either pfx or cert + key, not both"
	case c.Pfx == "" && (c.Cert != "") != (c.Key != ""):
		return "cert and key must both be set"
	case c.Pfx == "" && c.Cert == "" && c.CA == "":
		return "no certificate file set"
	}
	return ""
}

// OAuth2 settings: client credentials (docs/SCHEMA_PRELAUNCH.md section 1) or
// authorization code (docs/OAUTH2_AUTHCODE.md; parsed, never run by the CLI).
type OAuth2 struct {
	Grant        string // client_credentials or authorization_code
	AuthURL      string // authorization_code
	RedirectURI  string // authorization_code, optional loopback URL
	NoPKCE       bool   // authorization_code: "pkce": false
	TokenURL     string
	ClientID     string
	ClientSecret string
	Scope        string
	Audience     string
	ClientAuth   string // basic or body
	ExtraParams  []KeyValue
}

// Request is a normalized request file.
type Request struct {
	// Protocol is "" for HTTP, "websocket" or "sse" (additive "protocol" field).
	// The CLI does not run websocket/sse requests yet: the runner reports them SKIPPED.
	Protocol string
	Name     string
	Method   string
	URL      string
	Seq      *float64
	Params   []KeyValue
	// PathParams are per-request values for {{name}} in the URL; a non-empty
	// value wins over the environment for the URL only (same as the extension).
	PathParams []KeyValue
	Headers    []KeyValue
	Body       Body
	Auth       Auth
	ExpectSet  bool
	Expect     int
	// MaxTimeMs and Assertions come from expect (0 / nil when absent).
	MaxTimeMs  int
	Assertions []Assertion
	// gRPC (protocol "grpc"): validated only; the runner reports SKIPPED.
	GrpcService, GrpcMethod string
	GrpcProtoFiles          []string
	// Socket.IO (protocol "socketio"): validated only; the runner reports SKIPPED.
	SocketIOPath, SocketIOEvent string
	// Captures come from the additive "capture" array (nil when absent).
	Captures []Capture
	// HasScripts is true when the file has non-empty "scripts" (pre/post JS).
	// The Go CLI has no JS engine: scripts are NOT run and the runner warns.
	HasScripts bool
	Settings   Settings
}

// Settings mirrors the optional per-request "settings" object (src/model/schema.ts
// RequestSettings). The zero value is the safe default: verification on,
// redirects followed (max 10), --timeout.
type Settings struct {
	// SkipTLSVerify is true when the file says "verifySsl": false.
	SkipTLSVerify bool
	// NoRedirects is true when the file says "followRedirects": false.
	NoRedirects bool
	// MaxRedirects is nil when unset (default 10).
	MaxRedirects *int
	// TimeoutMs is 0 when unset (use --timeout).
	TimeoutMs int
	// ClientCert is nil when unset.
	ClientCert *ClientCert
}

func parseSettings(v any) (Settings, error) {
	var s Settings
	if v == nil {
		return s, nil
	}
	o, ok := v.(map[string]any)
	if !ok {
		return s, ferr("\"settings\" must be an object")
	}
	for _, k := range []string{"verifySsl", "followRedirects"} {
		x, present := o[k]
		if !present {
			continue
		}
		b, ok := x.(bool)
		if !ok {
			return s, ferr("\"settings.%s\" must be true or false", k)
		}
		if k == "verifySsl" {
			s.SkipTLSVerify = !b
		} else {
			s.NoRedirects = !b
		}
	}
	if x, present := o["maxRedirects"]; present {
		n, ok := x.(float64)
		if !ok || n != float64(int(n)) || n < 0 || n > 50 {
			return s, ferr("\"settings.maxRedirects\" must be an integer from 0 to 50")
		}
		m := int(n)
		s.MaxRedirects = &m
	}
	if x, present := o["timeoutMs"]; present {
		n, ok := x.(float64)
		if !ok || n != float64(int(n)) || n < 1 || n > 3600000 {
			return s, ferr("\"settings.timeoutMs\" must be an integer from 1 to 3600000")
		}
		s.TimeoutMs = int(n)
	}
	if x, present := o["clientCert"]; present && x != nil {
		co, ok := x.(map[string]any)
		if !ok {
			return s, ferr("\"settings.clientCert\" must be an object")
		}
		c := &ClientCert{}
		for _, f := range []struct {
			k string
			p *string
		}{{"cert", &c.Cert}, {"key", &c.Key}, {"pfx", &c.Pfx}, {"passphrase", &c.Passphrase}, {"ca", &c.CA}} {
			v, present := co[f.k]
			if !present || v == nil {
				continue
			}
			str, ok := v.(string)
			if !ok {
				return s, ferr("\"settings.clientCert.%s\" must be a string", f.k)
			}
			*f.p = str
		}
		if *c != (ClientCert{}) {
			s.ClientCert = c
		}
	}
	return s, nil
}

// FormatError reports an invalid request or environments file.
type FormatError struct{ Msg string }

func (e *FormatError) Error() string { return e.Msg }

func ferr(format string, a ...any) error { return &FormatError{fmt.Sprintf(format, a...)} }

// IsRequestObject reports whether raw JSON is an object with "kind":"request".
// Other JSON files are ignored by discovery.
func IsRequestObject(raw any) bool {
	o, ok := raw.(map[string]any)
	return ok && o["kind"] == "request"
}

// DecodeJSON parses JSON keeping numbers as float64 like JavaScript.
func DecodeJSON(data []byte) (any, error) {
	var raw any
	dec := json.NewDecoder(bytes.NewReader(data))
	if err := dec.Decode(&raw); err != nil {
		return nil, err
	}
	if dec.More() {
		return nil, fmt.Errorf("unexpected data after JSON value")
	}
	return raw, nil
}

// ParseRequest parses and validates request file text.
func ParseRequest(data []byte) (*Request, error) {
	raw, err := DecodeJSON(data)
	if err != nil {
		return nil, ferr("invalid JSON: %v", err)
	}
	r, err := NormalizeRequest(raw)
	if err != nil {
		return nil, err
	}
	// Re-read expect with key order preserved, so assertion values print
	// exactly like JSON.stringify in the extension.
	if ord, err := DecodeOrdered(data); err == nil {
		if o, ok := ord.(*Object); ok {
			if e, err := ParseExpect(o.M["expect"]); err == nil {
				r.applyExpect(e)
			}
		}
	}
	return r, nil
}

func (r *Request) applyExpect(e *Expect) {
	r.ExpectSet, r.Expect, r.MaxTimeMs, r.Assertions = false, 0, 0, nil
	if e == nil {
		return
	}
	r.ExpectSet, r.Expect = e.StatusSet, e.Status
	if e.MaxTimeSet {
		r.MaxTimeMs = e.MaxTimeMs
	}
	r.Assertions = e.Assertions
}

// jsString mirrors String(v) for the scalar values request files contain.
func jsString(v any, def string) string {
	switch t := v.(type) {
	case nil:
		return def
	case string:
		return t
	case bool:
		if t {
			return "true"
		}
		return "false"
	case float64:
		return formatNumber(t)
	case *Object:
		return "[object Object]"
	default:
		b, _ := json.Marshal(t)
		if _, isMap := t.(map[string]any); isMap {
			return "[object Object]"
		}
		return string(b)
	}
}

// truthy mirrors JavaScript truthiness for decoded JSON values.
func truthy(v any) bool {
	switch t := v.(type) {
	case nil:
		return false
	case bool:
		return t
	case string:
		return t != ""
	case float64:
		return t != 0 && t == t
	}
	return true
}

func formatNumber(f float64) string {
	b, _ := json.Marshal(f)
	return string(b)
}

func kvList(v any, field string) ([]KeyValue, error) {
	if v == nil {
		return nil, nil
	}
	arr, ok := v.([]any)
	if !ok {
		return nil, ferr("%q must be an array", field)
	}
	out := make([]KeyValue, 0, len(arr))
	for i, item := range arr {
		o, ok := item.(map[string]any)
		if !ok {
			return nil, ferr("\"%s[%d]\" must be an object", field, i)
		}
		out = append(out, KeyValue{Name: jsString(o["name"], ""), Value: jsString(o["value"], ""), Enabled: o["enabled"] != false})
	}
	return out, nil
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func parseBody(v any) (Body, error) {
	if v == nil {
		return Body{Type: "none"}, nil
	}
	o, ok := v.(map[string]any)
	if !ok {
		return Body{}, ferr("\"body\" must be an object")
	}
	b := Body{Type: jsString(o["type"], "none")}
	if !contains(BodyTypes, b.Type) {
		return Body{}, ferr("unknown body type %q", b.Type)
	}
	if c, ok := o["content"]; ok {
		b.Content = jsString(c, "")
	}
	if c, ok := o["variables"]; ok {
		b.Variables = jsString(c, "")
	}
	if f, ok := o["form"]; ok {
		form, err := kvList(f, "body.form")
		if err != nil {
			return Body{}, err
		}
		arr := f.([]any)
		for i := range form {
			fo := arr[i].(map[string]any)
			switch t := fo["type"]; t {
			case nil, "text":
			case "file":
				if b.Type != "form-data" {
					return Body{}, ferr("\"body.form[%d]\": file fields are only allowed in form-data bodies", i)
				}
				form[i].File = true
				if s, ok := fo["contentType"].(string); ok {
					form[i].ContentType = s
				}
				if s, ok := fo["fileName"].(string); ok {
					form[i].FileName = s
				}
			default:
				return Body{}, ferr("\"body.form[%d].type\" must be \"text\" or \"file\"", i)
			}
		}
		b.Form = form
	}
	if f, ok := o["file"]; ok {
		b.File = jsString(f, "")
	}
	return b, nil
}

func parseAuth(v any) (Auth, error) {
	if v == nil {
		return Auth{Type: "none"}, nil
	}
	o, ok := v.(map[string]any)
	if !ok {
		return Auth{}, ferr("\"auth\" must be an object")
	}
	switch t := o["type"]; t {
	case nil, "none":
		return Auth{Type: "none"}, nil
	case "inherit":
		// Resolved from _folder.json before sending (discover.ApplyFolderSettings).
		return Auth{Type: "inherit"}, nil
	case "ntlm":
		// Parsed so the file loads; the CLI does not implement NTLM yet (runner reports it, nothing is sent).
		return Auth{Type: "ntlm", Username: jsString(o["username"], ""), Password: jsString(o["password"], "")}, nil
	case "basic":
		return Auth{Type: "basic", Username: jsString(o["username"], ""), Password: jsString(o["password"], "")}, nil
	case "digest":
		return Auth{Type: "digest", Username: jsString(o["username"], ""), Password: jsString(o["password"], "")}, nil
	case "awsv4":
		return Auth{Type: "awsv4", AWS: &AwsV4{AccessKeyID: jsString(o["accessKeyId"], ""), SecretAccessKey: jsString(o["secretAccessKey"], ""),
			SessionToken: jsString(o["sessionToken"], ""), Region: jsString(o["region"], ""), Service: jsString(o["service"], "")}}, nil
	case "bearer":
		a := Auth{Type: "bearer", Token: jsString(o["token"], "")}
		if p, ok := o["prefix"]; ok {
			a.Prefix, a.HasPrefix = jsString(p, ""), true
		}
		return a, nil
	case "oauth2":
		grant := jsString(o["grant"], "client_credentials")
		if grant != "client_credentials" && grant != "authorization_code" {
			return Auth{}, ferr("unsupported oauth2 grant \"%s\"", grant)
		}
		clientAuth := jsString(o["clientAuth"], "basic")
		if clientAuth != "basic" && clientAuth != "body" {
			return Auth{}, ferr("unsupported oauth2 clientAuth \"%s\"", clientAuth)
		}
		a := &OAuth2{Grant: grant, TokenURL: jsString(o["tokenUrl"], ""), ClientID: jsString(o["clientId"], ""),
			ClientSecret: jsString(o["clientSecret"], ""), ClientAuth: clientAuth}
		if truthy(o["scope"]) {
			a.Scope = jsString(o["scope"], "")
		}
		if truthy(o["audience"]) {
			a.Audience = jsString(o["audience"], "")
		}
		if ep, ok := o["extraParams"]; ok {
			list, err := kvList(ep, "auth.extraParams")
			if err != nil {
				return Auth{}, err
			}
			a.ExtraParams = list
		}
		if grant == "authorization_code" {
			a.AuthURL = jsString(o["authUrl"], "")
			if ru, present := o["redirectUri"]; present && ru != nil && ru != "" {
				s, ok := ru.(string)
				if !ok || !LoopbackRedirectRE.MatchString(s) {
					return Auth{}, ferr("\"auth.redirectUri\" must be a loopback URL like http://127.0.0.1:8765/callback")
				}
				a.RedirectURI = s
			}
			if pk, present := o["pkce"]; present && pk != nil {
				b, ok := pk.(bool)
				if !ok {
					return Auth{}, ferr("\"auth.pkce\" must be true or false")
				}
				a.NoPKCE = !b
			}
		}
		return Auth{Type: "oauth2", OAuth2: a}, nil
	default:
		return Auth{}, ferr("unknown auth type %q", jsString(t, ""))
	}
}

// NormalizeRequest validates a decoded JSON value. Newer versions are refused.
func NormalizeRequest(raw any) (*Request, error) {
	if !IsRequestObject(raw) {
		return nil, ferr("not a request file (missing \"kind\": \"request\")")
	}
	o := raw.(map[string]any)
	version := float64(FormatVersion)
	if v, ok := o["version"].(float64); ok {
		version = v
	}
	if version > FormatVersion {
		return nil, ferr("request file version %s is newer than supported version %d", formatNumber(version), FormatVersion)
	}
	method := strings.ToUpper(jsString(o["method"], "GET"))
	if !contains(Methods, method) {
		return nil, ferr("unsupported method %q", method)
	}
	r := &Request{Name: jsString(o["name"], "Untitled"), Method: method, URL: jsString(o["url"], "")}
	var err error
	if r.Params, err = kvList(o["params"], "params"); err != nil {
		return nil, err
	}
	if r.PathParams, err = kvList(o["pathParams"], "pathParams"); err != nil {
		return nil, err
	}
	if r.Headers, err = kvList(o["headers"], "headers"); err != nil {
		return nil, err
	}
	if r.Body, err = parseBody(o["body"]); err != nil {
		return nil, err
	}
	if r.Auth, err = parseAuth(o["auth"]); err != nil {
		return nil, err
	}
	if s, ok := o["seq"].(float64); ok {
		r.Seq = &s
	}
	if r.Settings, err = parseSettings(o["settings"]); err != nil {
		return nil, err
	}
	if err = parseProtocol(o, r); err != nil {
		return nil, err
	}
	e, err := ParseExpect(o["expect"])
	if err != nil {
		return nil, err
	}
	r.applyExpect(e)
	if sc, ok := o["scripts"].(map[string]any); ok {
		for _, k := range []string{"pre", "post"} {
			if v, ok := sc[k].(string); ok && v != "" {
				r.HasScripts = true
			}
		}
	}
	if r.Captures, err = ParseCaptures(o["capture"]); err != nil {
		return nil, err
	}
	return r, nil
}

// LoopbackRedirectRE mirrors LOOPBACK_REDIRECT_RE in src/model/schema.ts.
var LoopbackRedirectRE = regexp.MustCompile(`^http://(127\.0\.0\.1|localhost|\[::1\]):([1-9][0-9]{0,4})(/[A-Za-z0-9._~/-]*)?$`)

var grpcNameRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.]*$`)

// grpcPathOK mirrors GRPC_PATH_RE (workspace-relative, no "..", not absolute).
func grpcPathOK(p string) bool {
	if p == "" || strings.ContainsAny(p, "\x00\r\n") || p[0] == '/' || p[0] == '\\' {
		return false
	}
	if len(p) >= 2 && p[1] == ':' && ((p[0] >= 'A' && p[0] <= 'Z') || (p[0] >= 'a' && p[0] <= 'z')) {
		return false
	}
	for _, seg := range strings.FieldsFunc(p, func(r rune) bool { return r == '/' || r == '\\' }) {
		if seg == ".." {
			return false
		}
	}
	return true
}

// parseGrpc mirrors the grpc branch of parseProtocol in src/model/schema.ts.
// The CLI reports gRPC requests as SKIPPED; it only validates them.
func parseGrpc(o map[string]any, r *Request, hasWS bool) error {
	r.Method = "GET"
	if hasWS {
		return ferr("\"websocket\" is only allowed with \"protocol\": \"websocket\"")
	}
	if t := r.Body.Type; t != "none" && t != "json" {
		return ferr("grpc message must be body type json or none (got %q)", t)
	}
	g, ok := asMap(o["grpc"])
	if !ok {
		return ferr("\"grpc\" must be an object with \"service\" and \"method\"")
	}
	name := func(k string) (string, error) {
		v, present := g[k]
		if !present || v == nil {
			return "", nil
		}
		s, ok := v.(string)
		if !ok || (s != "" && !grpcNameRe.MatchString(s)) {
			return "", ferr("\"grpc.%s\" must be a name like helloworld.Greeter / SayHello", k)
		}
		return s, nil
	}
	paths := func(k string) ([]string, error) {
		v, present := g[k]
		if !present || v == nil {
			return nil, nil
		}
		arr, ok := v.([]any)
		if !ok {
			return nil, ferr("\"grpc.%s\" must be an array of workspace-relative paths", k)
		}
		var out []string
		for _, x := range arr {
			s, ok := x.(string)
			if !ok || !grpcPathOK(s) {
				return nil, ferr("\"grpc.%s\" must be an array of workspace-relative paths", k)
			}
			out = append(out, s)
		}
		return out, nil
	}
	var err error
	if r.GrpcService, err = name("service"); err != nil {
		return err
	}
	if r.GrpcMethod, err = name("method"); err != nil {
		return err
	}
	if r.GrpcProtoFiles, err = paths("protoFiles"); err != nil {
		return err
	}
	if _, err = paths("importPaths"); err != nil {
		return err
	}
	return nil
}

var subprotocolRe = regexp.MustCompile("^[!#$%&'*+.^_`|~0-9A-Za-z-]+$")

var sioPathRe = regexp.MustCompile(`^/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$`)

// sioReserved mirrors SIO_RESERVED_EVENTS in src/model/schema.ts.
var sioReserved = map[string]bool{"connect": true, "connect_error": true, "disconnect": true, "disconnecting": true, "newListener": true, "removeListener": true}

// parseSocketIO mirrors the socketio branch of parseProtocol in src/model/schema.ts.
func parseSocketIO(o map[string]any, r *Request, hasWS bool) error {
	r.Method = "GET"
	if hasWS {
		return ferr("\"websocket\" is only allowed with \"protocol\": \"websocket\"")
	}
	if t := r.Body.Type; t != "none" && t != "text" && t != "json" {
		return ferr("socketio emit draft must be body type none, text or json (got %q)", t)
	}
	v, ok := o["socketio"]
	if !ok || v == nil {
		return nil
	}
	m, ok := v.(map[string]any)
	if !ok {
		return ferr("\"socketio\" must be an object")
	}
	if pv, ok := m["path"]; ok && pv != nil && pv != "" {
		ps, ok := pv.(string)
		if !ok || !sioPathRe.MatchString(ps) {
			return ferr("\"socketio.path\" must be a path starting with /")
		}
		r.SocketIOPath = ps
	}
	if ev, ok := m["event"]; ok && ev != nil && ev != "" {
		es, ok := ev.(string)
		n := len(utf16.Encode([]rune(es)))
		if !ok || n < 1 || n > 200 || strings.ContainsAny(es, "\x00\r\n") {
			return ferr("\"socketio.event\" must be a single-line event name (1-200 chars)")
		}
		if sioReserved[es] {
			return ferr("\"socketio.event\" cannot be the reserved name %q", es)
		}
		r.SocketIOEvent = es
	}
	return nil
}

// parseProtocol mirrors parseProtocol in src/model/schema.ts.
func parseProtocol(o map[string]any, r *Request) error {
	p := "http"
	if v, present := o["protocol"]; present && v != nil {
		s, ok := v.(string)
		if !ok || (s != "http" && s != "websocket" && s != "sse" && s != "grpc" && s != "socketio") {
			return ferr("unknown protocol %q (expected http, websocket, sse, grpc or socketio)", jsString(v, ""))
		}
		p = s
	}
	_, hasWS := o["websocket"]
	if _, hasGrpc := o["grpc"]; hasGrpc && p != "grpc" {
		return ferr("\"grpc\" is only allowed with \"protocol\": \"grpc\"")
	}
	if _, hasSio := o["socketio"]; hasSio && p != "socketio" {
		return ferr("\"socketio\" is only allowed with \"protocol\": \"socketio\"")
	}
	switch p {
	case "socketio":
		if err := parseSocketIO(o, r, hasWS); err != nil {
			return err
		}
		r.Protocol = p
		return nil
	case "grpc":
		if err := parseGrpc(o, r, hasWS); err != nil {
			return err
		}
		r.Protocol = p
		return nil
	case "http":
		if hasWS {
			return ferr("\"websocket\" is only allowed with \"protocol\": \"websocket\"")
		}
		return nil
	case "sse":
		if r.Method != "GET" {
			return ferr("sse requests must use method GET")
		}
		if r.Body.Type != "none" {
			return ferr("sse requests cannot have a body")
		}
		if hasWS {
			return ferr("\"websocket\" is only allowed with \"protocol\": \"websocket\"")
		}
	case "websocket":
		r.Method = "GET"
		if t := r.Body.Type; t != "none" && t != "text" && t != "json" {
			return ferr("websocket message draft must be body type none, text or json (got %q)", t)
		}
		if w, ok := o["websocket"]; ok && w != nil {
			wm, ok := w.(map[string]any)
			if !ok {
				return ferr("\"websocket\" must be an object")
			}
			if sp, present := wm["subprotocols"]; present {
				arr, ok := sp.([]any)
				bad := !ok
				seen := map[string]bool{}
				for _, x := range arr {
					s, ok := x.(string)
					if !ok || !subprotocolRe.MatchString(s) {
						bad = true
						break
					}
					if seen[s] {
						return ferr("\"websocket.subprotocols\" has duplicates")
					}
					seen[s] = true
				}
				if bad {
					return ferr("\"websocket.subprotocols\" must be an array of protocol names (letters, digits and !#$%%&'*+.^_`|~-)")
				}
			}
		}
	}
	r.Protocol = p
	return nil
}
