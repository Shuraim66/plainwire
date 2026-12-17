// Package runner runs discovered requests sequentially and decides pass/fail,
// mirroring src/runner/runner.ts. Every string in a Result has already been
// passed through the Redactor, so reporters can print it as-is.
package runner

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/assert"
	"github.com/Shuraim66/plainwire/cli/internal/build"
	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/httpx"
	"github.com/Shuraim66/plainwire/cli/internal/model"
	"github.com/Shuraim66/plainwire/cli/internal/oauth2"
)

// Header is a masked header pair for verbose output.
type Header struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// Result of one request.
type Result struct {
	Label    string `json:"label"`
	Name     string `json:"name"`
	Folder   string `json:"folder"`
	File     string `json:"file"`
	Method   string `json:"method"`
	URL      string `json:"url"`
	Status   int    `json:"status"`
	Expected string `json:"expected"`
	Passed   bool   `json:"passed"`
	Sent     bool   `json:"sent"`
	// StatusPassed: sent and the status matched (expect.status or 2xx). False when
	// Passed is false only because of assertions / scripts it stays true.
	StatusPassed bool `json:"-"`
	// Skipped is true for websocket/sse requests (not run by the CLI yet). Neither passed nor failed.
	Skipped bool `json:"skipped,omitempty"`
	// Stopped: the request was not sent because a load test ended (Options.Pace).
	Stopped bool `json:"-"`
	// Iteration is the 1-based iteration of a data-driven or repeated run (0: single run).
	Iteration int           `json:"iteration,omitempty"`
	Duration  time.Duration `json:"-"`
	Reason    string        `json:"reason,omitempty"`
	// Warning is set whatever the outcome when TLS verification was off.
	Warning string `json:"warning,omitempty"`
	// Assertions holds every expect.assertions / maxTimeMs check (masked).
	Assertions []assert.Check `json:"assertions,omitempty"`

	// Verbose details (masked).
	RequestHeaders  []Header `json:"requestHeaders,omitempty"`
	ResponseHeaders []Header `json:"responseHeaders,omitempty"`
	ContentType     string   `json:"contentType,omitempty"`
	Size            int64    `json:"size"`
	Truncated       bool     `json:"truncated,omitempty"`
	Redirects       int      `json:"redirects,omitempty"`
	// Body is the raw response body, only with Options.KeepBody. Not redacted here.
	Body []byte `json:"-"`
}

// Summary of a run.
type Summary struct {
	Results  []Result
	Passed   int
	Failed   int
	Skipped  int
	Duration time.Duration
}

// Options for a run.
type Options struct {
	Maps            []model.VarMap
	Redactor        *Redactor
	Timeout         time.Duration
	AllowUnresolved bool
	Hosts           *HostPolicy
	Transport       http.RoundTripper
	UserAgent       string
	OnResult        func(r Result, index int)
	// Tokens is the per-run OAuth2 token cache (memory only). Nil creates one.
	Tokens *oauth2.Cache
	// Jar is an in-memory cookie jar shared by the run (--cookies). Nil: no cookies.
	Jar http.CookieJar
	// ReadFile reads file uploads (form-data file fields, binary bodies).
	// Nil: such requests fail without being sent.
	ReadFile build.FileReader
	// StrictTLS ignores settings.verifySsl = false (--strict-tls): verification always on.
	StrictTLS bool
	// Pace, when set, is called right before every HTTP send (load testing:
	// rate limit and stop). An error aborts that request; ErrStopped marks it
	// Stopped instead of failed.
	Pace func(ctx context.Context) error
	// Captured holds variables captured during the run ("capture" in request
	// files). Memory only; resolved before Maps. Nil creates one per run.
	Captured model.VarMap
	// KeepBody keeps every response body (up to the httpx limit) in Result.Body (MCP).
	KeepBody bool
}

// ErrStopped is returned by a Pace hook when a load test has ended.
var ErrStopped = errors.New("load test ended before this request was sent")

// TLSOffWarning is attached to every result sent with TLS verification off.
// ScriptsSkippedWarning is attached when a request has pre/post scripts (the CLI cannot run them).
const ScriptsSkippedWarning = "pre/post-request scripts were NOT run (the CLI has no script engine; run them from VS Code)"

const TLSOffWarning = "TLS certificate verification was OFF for this request (settings.verifySsl = false)"

// CheckStatus: expect.status if set, else any 2xx. Errors always fail.
func CheckStatus(req *model.Request, status int, sendErr bool) (passed bool, expected string) {
	expected = "2xx"
	if req.ExpectSet {
		expected = fmt.Sprint(req.Expect)
	}
	switch {
	case sendErr:
		return false, expected
	case req.ExpectSet:
		return status == req.Expect, expected
	default:
		return status >= 200 && status < 300, expected
	}
}

// Run executes items in order.
func Run(ctx context.Context, items []discover.Item, o Options) Summary {
	if o.Redactor == nil {
		o.Redactor = NewRedactor()
	}
	if o.Tokens == nil {
		o.Tokens = oauth2.NewCache()
	}
	if o.Captured == nil {
		o.Captured = model.VarMap{}
	}
	o.Maps = append([]model.VarMap{o.Captured}, o.Maps...)
	red := o.Redactor.Redact
	started := time.Now()
	var s Summary
	for i, it := range items {
		r := runOne(ctx, it, o)
		r.Label, r.Name, r.Folder = red(r.Label), red(r.Name), red(r.Folder)
		r.URL, r.Reason = MaskURL(r.URL, o.Redactor), red(r.Reason)
		for i := range r.Assertions {
			c := &r.Assertions[i]
			c.Label, c.Expected, c.Received = red(c.Label), red(c.Expected), red(c.Received)
		}
		s.Results = append(s.Results, r)
		if r.Skipped {
			s.Skipped++
		} else if r.Passed {
			s.Passed++
		} else {
			s.Failed++
		}
		if o.OnResult != nil {
			o.OnResult(r, i)
		}
	}
	s.Duration = time.Since(started)
	return s
}

func runOne(ctx context.Context, it discover.Item, o Options) Result {
	r := Result{Label: it.Label, Name: it.Name, Folder: it.Folder, File: it.File, Method: "?", Expected: "-"}
	if it.Request == nil {
		r.Reason = it.LoadError
		if r.Reason == "" {
			r.Reason = "could not load request"
		}
		return r
	}
	if p := it.Request.Protocol; p == "websocket" || p == "sse" || p == "grpc" || p == "socketio" {
		kind, m := "WebSocket", "WS"
		switch p {
		case "sse":
			kind, m = "SSE", "SSE"
		case "grpc":
			kind, m = "gRPC", "GRPC"
		case "socketio":
			kind, m = "Socket.IO", "SIO"
		}
		r.Method, r.URL, r.Skipped = m, it.Request.URL, true
		r.Reason = "SKIPPED: " + kind + " requests are not run by the CLI yet (post-launch); open the request in the VS Code extension to connect"
		return r
	}
	b := build.BuildWithFiles(it.Request, o.Maps, o.ReadFile)
	r.Method, r.URL = b.Method, b.URL
	_, r.Expected = CheckStatus(it.Request, 0, true)
	if it.Request.Auth.Type == "ntlm" {
		r.Reason = "NTLM auth is not supported by the CLI yet; nothing was sent (send it from VS Code)"
		return r
	}

	var checkHost func(*url.URL) error
	if o.Hosts != nil {
		checkHost = o.Hosts.Check
	}
	if a := it.Request.Auth.OAuth2; it.Request.Auth.Type == "oauth2" && a != nil && a.Grant == "authorization_code" {
		r.Reason = "oauth2 authorization code needs a browser sign-in, which the CLI cannot do (not sent); run this request from the VS Code extension"
		return r
	}
	var tr *oauth2.TokenRequest
	fetcher := &oauth2.Fetcher{Timeout: o.Timeout, CheckHost: checkHost, Transport: o.Transport, UserAgent: o.UserAgent,
		AddSecret: o.Redactor.Add, Redact: o.Redactor.Redact}
	if it.Request.Auth.Type == "oauth2" && it.Request.Auth.OAuth2 != nil {
		tr = oauth2.BuildTokenRequest(it.Request.Auth.OAuth2, o.Maps)
		// Register the client secret before anything can be printed.
		fetcher.RegisterSecrets(tr)
	}
	sg := resolveSigning(it.Request, o.Maps, o.Redactor)
	b.MissingVars = appendUnique(b.MissingVars, sg.missing...)
	setHeaders := func() {
		r.RequestHeaders = r.RequestHeaders[:0]
		for _, h := range b.Headers {
			r.RequestHeaders = append(r.RequestHeaders, Header{h.Name, MaskHeader(h.Name, h.Value, o.Redactor)})
		}
	}
	setHeaders()

	var notes []string
	if len(b.MissingVars) > 0 || (tr != nil && len(tr.MissingVars) > 0) {
		var names []string
		seen := map[string]bool{}
		var all []string
		all = append(all, b.MissingVars...)
		if tr != nil {
			all = append(all, tr.MissingVars...)
		}
		for _, v := range all {
			if !seen[v] {
				seen[v] = true
				names = append(names, "{{"+v+"}}")
			}
		}
		msg := "unresolved: " + strings.Join(names, ", ")
		// OAuth2 settings with unresolved variables are never sent, even with
		// --allow-unresolved: a literal {{secret}} must not reach a token endpoint.
		if !o.AllowUnresolved || (tr != nil && len(tr.MissingVars) > 0) {
			r.Reason = msg + " (not sent; use --allow-unresolved to send literally)"
			if tr != nil && len(tr.MissingVars) > 0 {
				r.Reason = msg + " (not sent; oauth2 settings must resolve)"
			}
			return r
		}
		notes = append(notes, msg)
	}
	if b.FileError != "" {
		r.Reason = o.Redactor.Redact(b.FileError) + " (not sent)"
		return r
	}
	var clientCerts []tls.Certificate
	var rootCAs *x509.CertPool
	if sg.cert != nil {
		var cerr error
		if clientCerts, rootCAs, cerr = loadClientCert(sg.cert, o.ReadFile); cerr != nil {
			r.Reason = o.Redactor.Redact(cerr.Error()) + " (not sent)"
			return r
		}
	}
	if sg.aws != nil {
		if serr := signAWS(ctx, b, sg.aws, time.Now()); serr != nil {
			r.Reason = o.Redactor.Redact(serr.Error()) + " (not sent)"
			return r
		}
		setHeaders()
	}

	send := func() (*httpx.Response, error) {
		if o.Pace != nil {
			if err := o.Pace(ctx); err != nil {
				return nil, err
			}
		}
		st := it.Request.Settings
		ho := httpx.Options{Timeout: o.Timeout, CheckHost: checkHost, Transport: o.Transport, UserAgent: o.UserAgent,
			KeepBody: o.KeepBody || len(it.Request.Assertions) > 0 || len(it.Request.Captures) > 0, Jar: o.Jar, NoRedirects: st.NoRedirects, MaxRedirects: st.MaxRedirects,
			ClientCerts: clientCerts, RootCAs: rootCAs}
		if st.TimeoutMs > 0 {
			ho.Timeout = time.Duration(st.TimeoutMs) * time.Millisecond
		}
		if it.Request.HasScripts {
			r.Warning = ScriptsSkippedWarning
		}
		if st.SkipTLSVerify && !o.StrictTLS {
			ho.InsecureSkipVerify = true
			if r.Warning != "" {
				r.Warning = TLSOffWarning + "; " + r.Warning
			} else {
				r.Warning = TLSOffWarning
			}
		}
		return httpx.Send(ctx, b, ho)
	}
	var res *httpx.Response
	var err error
	if tr != nil {
		// Check the request host first so no token is fetched for a request
		// that would be blocked anyway.
		if u, perr := url.Parse(b.URL); perr == nil && checkHost != nil {
			if herr := checkHost(u); herr != nil {
				r.Reason = herr.Error()
				return r
			}
		}
		key := oauth2.CacheKey(tr)
		token := func(force bool) error {
			if !force {
				if t, ok := o.Tokens.Get(key); ok {
					applyBearer(b, t)
					return nil
				}
			}
			t, exp, ferr := fetcher.Fetch(ctx, tr)
			if ferr != nil {
				return ferr
			}
			o.Tokens.Set(key, t, exp)
			applyBearer(b, t)
			return nil
		}
		if err = token(false); err == nil {
			res, err = send()
			if err == nil && res.Status == http.StatusUnauthorized {
				// Drop the token, fetch a fresh one and retry once.
				o.Tokens.Delete(key)
				if err = token(true); err == nil {
					res, err = send()
					notes = append(notes, "retried once after 401 with a new oauth2 token")
				}
			}
		}
		setHeaders()
	} else {
		res, err = send()
		if sg.isDigest && err == nil && res.Status == http.StatusUnauthorized && !hasHeader(b.Headers, "authorization") {
			v, derr := digestRetry(res.Headers, b.Method, b.URL, sg.digestUser, sg.digestPass)
			if derr != nil {
				err = derr
			} else if v != "" {
				b.Headers = append(b.Headers, build.Header{Name: "Authorization", Value: v})
				setHeaders()
				first := res.Duration
				if res, err = send(); err == nil {
					res.Duration += first
					notes = append(notes, "digest challenge answered (one retry)")
				}
			}
		}
	}
	if err != nil {
		r.Stopped = errors.Is(err, ErrStopped)
		r.Reason = strings.Join(append([]string{err.Error()}, notes...), "; ")
		r.Assertions = append(evaluate(it.Request, nil, err, o), capture(it.Request, nil, err, o)...)
		return r
	}
	r.Sent = true
	// Captures first: secret values are registered before headers are masked.
	capChecks := capture(it.Request, res, nil, o)
	r.Status, r.Duration = res.Status, res.Duration
	r.ContentType, r.Size, r.Truncated, r.Redirects = res.ContentType, res.Size, res.Truncated, res.Hops
	if o.KeepBody {
		r.Body = res.Body
	}
	keys := make([]string, 0, len(res.Headers))
	for k := range res.Headers {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		for _, v := range res.Headers[k] {
			r.ResponseHeaders = append(r.ResponseHeaders, Header{k, MaskHeader(k, v, o.Redactor)})
		}
	}
	statusPassed, _ := CheckStatus(it.Request, res.Status, false)
	r.Assertions = append(evaluate(it.Request, res, nil, o), capChecks...)
	r.Passed = statusPassed
	r.StatusPassed = statusPassed
	for _, c := range r.Assertions {
		r.Passed = r.Passed && c.Passed
	}
	if !statusPassed {
		notes = append([]string{fmt.Sprintf("expected %s, got %d", r.Expected, res.Status)}, notes...)
	}
	if res.Truncated {
		notes = append(notes, "response body exceeded 50 MB and was truncated")
	}
	if msg := assert.FailingMessage(r.Assertions); msg != "" {
		notes = append(notes, msg)
	}
	r.Reason = strings.Join(notes, "; ")
	return r
}

// applyBearer sets Authorization: Bearer <token>, replacing any user Authorization header.
func appendUnique(list []string, more ...string) []string {
	for _, m := range more {
		dup := false
		for _, x := range list {
			if x == m {
				dup = true
				break
			}
		}
		if !dup {
			list = append(list, m)
		}
	}
	return list
}

func hasHeader(hs []build.Header, name string) bool {
	for _, h := range hs {
		if strings.EqualFold(h.Name, name) {
			return true
		}
	}
	return false
}

func applyBearer(b *build.Built, token string) {
	kept := b.Headers[:0:0]
	for _, h := range b.Headers {
		if !strings.EqualFold(h.Name, "authorization") {
			kept = append(kept, h)
		}
	}
	b.Headers = append(kept, build.Header{Name: "Authorization", Value: "Bearer " + token})
}

// capture evaluates req.Captures, registers secret values with the redactor and
// stores the values in o.Captured for later requests. nil when there are none.
func capture(req *model.Request, res *httpx.Response, sendErr error, o Options) []assert.Check {
	if len(req.Captures) == 0 {
		return nil
	}
	cr := assert.EvaluateCaptures(req.Captures, assertResponse(res, sendErr))
	o.Redactor.Add(cr.Secrets...)
	for k, v := range cr.Vars {
		o.Captured[k] = v
	}
	return cr.Checks
}

// evaluate runs expect.assertions / maxTimeMs; nil when the request has none.
func evaluate(req *model.Request, res *httpx.Response, sendErr error, o Options) []assert.Check {
	if len(req.Assertions) == 0 && req.MaxTimeMs == 0 {
		return nil
	}
	return assert.Evaluate(req, assertResponse(res, sendErr), o.Maps, o.Redactor.Redact).Checks
}

func assertResponse(res *httpx.Response, sendErr error) assert.Response {
	ar := assert.Response{}
	if sendErr != nil {
		ar.Error = sendErr.Error()
	} else {
		ar.Status, ar.Body = res.Status, string(res.Body)
		ar.TimeMs = float64(res.Duration) / float64(time.Millisecond)
		keys := make([]string, 0, len(res.Headers))
		for k := range res.Headers {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			for _, v := range res.Headers[k] {
				ar.Headers = append(ar.Headers, [2]string{k, v})
			}
		}
	}
	return ar
}

// HostPolicy pins requests to a set of origins. With no origins configured,
// every http/https host is allowed (there is no interactive prompt in a CLI).
type HostPolicy struct {
	origins map[string]bool
	// strict: loopback plus origins only; an empty list allows loopback only (MCP).
	strict bool
}

// NewStrictHostPolicy is the MCP host gate, the same rule as the extension's
// src/mcp/tools.ts: localhost, 127.0.0.1 and [::1] are always allowed, other
// origins only when listed. An empty list never means "any host".
func NewStrictHostPolicy(origins []string) (*HostPolicy, error) {
	p, err := NewHostPolicy(origins)
	if err != nil {
		return nil, err
	}
	p.strict = true
	return p, nil
}

// NewHostPolicy parses origins such as https://api.example.com or http://localhost:3000.
func NewHostPolicy(origins []string) (*HostPolicy, error) {
	p := &HostPolicy{origins: map[string]bool{}}
	for _, o := range origins {
		u, err := url.Parse(strings.TrimRight(strings.TrimSpace(o), "/"))
		if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.User != nil {
			return nil, fmt.Errorf("invalid --allow-host %q: want an origin like https://api.example.com or http://localhost:3000", o)
		}
		p.origins[httpx.Origin(u)] = true
	}
	return p, nil
}

// Pinned reports whether any origins were given.
func (p *HostPolicy) Pinned() bool { return p != nil && len(p.origins) > 0 }

// Check returns an error if u's origin is not allowed.
func (p *HostPolicy) Check(u *url.URL) error {
	if p != nil && p.strict {
		h := strings.ToLower(u.Hostname())
		if h == "localhost" || h == "127.0.0.1" || h == "::1" || p.origins[httpx.Origin(u)] {
			return nil
		}
		return fmt.Errorf("host %s is not allowed for MCP (not sent). Allowed: loopback and origins in .plainwire/mcp.json \"allowedHosts\" or --allow-host; agents cannot change this list", httpx.Origin(u))
	}
	if !p.Pinned() || p.origins[httpx.Origin(u)] {
		return nil
	}
	return fmt.Errorf("host %s is not in --allow-host (not sent)", httpx.Origin(u))
}

// IsLocal reports whether a host is loopback.
func IsLocal(host string) bool {
	if strings.EqualFold(host, "localhost") || strings.HasSuffix(strings.ToLower(host), ".localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
