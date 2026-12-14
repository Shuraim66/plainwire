// Package runner runs discovered requests sequentially and decides pass/fail,
// mirroring src/runner/runner.ts. Every string in a Result has already been
// passed through the Redactor, so reporters can print it as-is.
package runner

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/shuraim/plainwire/cli/internal/build"
	"github.com/shuraim/plainwire/cli/internal/discover"
	"github.com/shuraim/plainwire/cli/internal/httpx"
	"github.com/shuraim/plainwire/cli/internal/model"
)

// Header is a masked header pair for verbose output.
type Header struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// Result of one request.
type Result struct {
	Label    string        `json:"label"`
	Name     string        `json:"name"`
	Folder   string        `json:"folder"`
	File     string        `json:"file"`
	Method   string        `json:"method"`
	URL      string        `json:"url"`
	Status   int           `json:"status"`
	Expected string        `json:"expected"`
	Passed   bool          `json:"passed"`
	Sent     bool          `json:"sent"`
	Duration time.Duration `json:"-"`
	Reason   string        `json:"reason,omitempty"`

	// Verbose details (masked).
	RequestHeaders  []Header `json:"requestHeaders,omitempty"`
	ResponseHeaders []Header `json:"responseHeaders,omitempty"`
	ContentType     string   `json:"contentType,omitempty"`
	Size            int64    `json:"size"`
	Truncated       bool     `json:"truncated,omitempty"`
	Redirects       int      `json:"redirects,omitempty"`
}

// Summary of a run.
type Summary struct {
	Results  []Result
	Passed   int
	Failed   int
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
}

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
	red := o.Redactor.Redact
	started := time.Now()
	var s Summary
	for i, it := range items {
		r := runOne(ctx, it, o)
		r.Label, r.Name, r.Folder = red(r.Label), red(r.Name), red(r.Folder)
		r.URL, r.Reason = MaskURL(r.URL, o.Redactor), red(r.Reason)
		s.Results = append(s.Results, r)
		if r.Passed {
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
	b := build.Build(it.Request, o.Maps)
	r.Method, r.URL = b.Method, b.URL
	_, r.Expected = CheckStatus(it.Request, 0, true)
	for _, h := range b.Headers {
		r.RequestHeaders = append(r.RequestHeaders, Header{h.Name, MaskHeader(h.Name, h.Value, o.Redactor)})
	}
	var notes []string
	if len(b.MissingVars) > 0 {
		names := make([]string, len(b.MissingVars))
		for i, v := range b.MissingVars {
			names[i] = "{{" + v + "}}"
		}
		msg := "unresolved: " + strings.Join(names, ", ")
		if !o.AllowUnresolved {
			r.Reason = msg + " (not sent; use --allow-unresolved to send literally)"
			return r
		}
		notes = append(notes, msg)
	}
	var checkHost func(*url.URL) error
	if o.Hosts != nil {
		checkHost = o.Hosts.Check
	}
	res, err := httpx.Send(ctx, b, httpx.Options{Timeout: o.Timeout, CheckHost: checkHost, Transport: o.Transport, UserAgent: o.UserAgent})
	if err != nil {
		r.Reason = strings.Join(append([]string{err.Error()}, notes...), "; ")
		return r
	}
	r.Sent = true
	r.Status, r.Duration = res.Status, res.Duration
	r.ContentType, r.Size, r.Truncated, r.Redirects = res.ContentType, res.Size, res.Truncated, res.Hops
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
	r.Passed, _ = CheckStatus(it.Request, res.Status, false)
	if !r.Passed {
		notes = append([]string{fmt.Sprintf("expected %s, got %d", r.Expected, res.Status)}, notes...)
	}
	if res.Truncated {
		notes = append(notes, "response body exceeded 50 MB and was truncated")
	}
	r.Reason = strings.Join(notes, "; ")
	return r
}

// HostPolicy pins requests to a set of origins. With no origins configured,
// every http/https host is allowed (there is no interactive prompt in a CLI).
type HostPolicy struct {
	origins map[string]bool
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
