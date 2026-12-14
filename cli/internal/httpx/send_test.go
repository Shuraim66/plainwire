package httpx

import (
	"compress/gzip"
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/build"
)

func mustURL(t *testing.T, s string) *url.URL {
	t.Helper()
	u, err := url.Parse(s)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

var allHeaders = []build.Header{
	hdr("Authorization", "Bearer s"), hdr("X-Api-Key", "k"), hdr("Cookie", "c=1"),
	hdr("Accept", "a/b"), hdr("User-Agent", "ua"), hdr("Content-Type", "application/json"), hdr("X-Custom", "1"),
}

func hdr(n, v string) build.Header { return build.Header{Name: n, Value: v} }

func names(hs []build.Header) []string {
	var out []string
	for _, h := range hs {
		out = append(out, h.Name)
	}
	return out
}

func TestRedirectHopMethodRewrite(t *testing.T) {
	from := mustURL(t, "http://a.test/x")
	body := []byte("data")
	cases := []struct {
		status           int
		method, want     string
		keepBody, keepCT bool
	}{
		{303, "POST", "GET", false, false},
		{303, "PUT", "GET", false, false},
		{303, "HEAD", "HEAD", false, false},
		{301, "POST", "GET", false, false},
		{302, "POST", "GET", false, false},
		{301, "PUT", "PUT", true, true},
		{307, "POST", "POST", true, true},
		{308, "PUT", "PUT", true, true},
	}
	for _, c := range cases {
		h, err := RedirectHop(from, "/y", c.status, c.method, allHeaders, body, true)
		if err != nil {
			t.Fatal(err)
		}
		if h.Method != c.want || h.HasBody != c.keepBody || (c.keepBody && string(h.Body) != "data") || (!c.keepBody && h.Body != nil) {
			t.Errorf("%d %s: %+v", c.status, c.method, h)
		}
		hasCT := false
		for _, x := range h.Headers {
			if x.Name == "Content-Type" {
				hasCT = true
			}
		}
		if hasCT != c.keepCT {
			t.Errorf("%d %s: content-type kept=%v", c.status, c.method, hasCT)
		}
		if h.URL.String() != "http://a.test/y" {
			t.Errorf("url %s", h.URL)
		}
	}
}

func TestRedirectHopHeaders(t *testing.T) {
	from := mustURL(t, "https://a.test/x")
	same, err := RedirectHop(from, "https://A.test:443/z", 307, "GET", allHeaders, nil, false)
	if err != nil || !reflect.DeepEqual(same.Headers, allHeaders) {
		t.Fatalf("same-origin should keep all: %v %v", err, same)
	}
	cross, err := RedirectHop(from, "https://b.test/z", 307, "GET", allHeaders, nil, false)
	if err != nil {
		t.Fatal(err)
	}
	if got := names(cross.Headers); !reflect.DeepEqual(got, []string{"Accept", "User-Agent", "Content-Type"}) {
		t.Fatalf("cross-origin kept %v", got)
	}
	port, _ := RedirectHop(from, "https://a.test:8443/z", 307, "GET", allHeaders, nil, false)
	if len(port.Headers) != 3 {
		t.Fatalf("different port is cross-origin: %v", names(port.Headers))
	}
	// Original slice untouched.
	if len(allHeaders) != 7 || allHeaders[0].Name != "Authorization" {
		t.Fatal("input mutated")
	}
}

func TestRedirectHopRefusals(t *testing.T) {
	if _, err := RedirectHop(mustURL(t, "https://a.test/"), "http://a.test/", 302, "GET", nil, nil, false); err == nil || !strings.Contains(err.Error(), "https to http") {
		t.Errorf("downgrade: %v", err)
	}
	for _, loc := range []string{"file:///etc/passwd", "ftp://a.test/", "javascript:alert(1)"} {
		if _, err := RedirectHop(mustURL(t, "http://a.test/"), loc, 302, "GET", nil, nil, false); err == nil || !strings.Contains(err.Error(), "scheme") {
			t.Errorf("%s: %v", loc, err)
		}
	}
	if _, err := RedirectHop(mustURL(t, "http://a.test/"), "https://a.test/", 302, "GET", nil, nil, false); err != nil {
		t.Errorf("upgrade should be fine: %v", err)
	}
}

func TestOriginAndScheme(t *testing.T) {
	for in, want := range map[string]string{
		"HTTP://Example.COM:80/a": "http://example.com",
		"https://x:443":           "https://x",
		"https://x:80":            "https://x:80",
		"http://[::1]:8080/":      "http://[::1]:8080",
	} {
		if got := Origin(mustURL(t, in)); got != want {
			t.Errorf("%s: %s", in, got)
		}
	}
	if CheckScheme(mustURL(t, "file:///x")) == nil || CheckScheme(mustURL(t, "https://x")) != nil {
		t.Fatal("CheckScheme")
	}
}

func send(t *testing.T, method, u string, hs []build.Header, opts Options) (*Response, error) {
	t.Helper()
	return Send(context.Background(), &build.Built{Method: method, URL: u, Headers: hs}, opts)
}

func TestSendCrossOriginRedirectStripsSecrets(t *testing.T) {
	var sawAuth, sawKey, sawAccept atomic.Value
	var hits atomic.Int32
	second := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		sawAuth.Store(r.Header.Get("Authorization"))
		sawKey.Store(r.Header.Get("X-Api-Key"))
		sawAccept.Store(r.Header.Get("Accept"))
		w.WriteHeader(200)
	}))
	defer second.Close()
	first := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" {
			t.Error("first hop should carry Authorization")
		}
		http.Redirect(w, r, second.URL+"/final", http.StatusFound)
	}))
	defer first.Close()
	res, err := send(t, "GET", first.URL+"/start", []build.Header{hdr("Authorization", "Bearer s3cr3t"), hdr("X-Api-Key", "k3y"), hdr("Accept", "text/plain")}, Options{Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != 200 || res.Hops != 1 || res.FinalURL != second.URL+"/final" || hits.Load() != 1 {
		t.Fatalf("%+v", res)
	}
	if sawAuth.Load() != "" || sawKey.Load() != "" {
		t.Fatalf("leaked: auth=%q key=%q", sawAuth.Load(), sawKey.Load())
	}
	if sawAccept.Load() != "text/plain" {
		t.Fatalf("accept dropped: %q", sawAccept.Load())
	}
}

func TestSendTooManyRedirects(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		http.Redirect(w, r, "/again", http.StatusFound)
	}))
	defer srv.Close()
	_, err := send(t, "GET", srv.URL, nil, Options{Timeout: 5 * time.Second})
	if err == nil || !strings.Contains(err.Error(), "too many redirects") {
		t.Fatalf("err %v", err)
	}
	if hits.Load() != MaxRedirects+1 {
		t.Fatalf("hits %d", hits.Load())
	}
}

func TestSendTimeout(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(5 * time.Second):
		}
	}))
	defer srv.Close()
	_, err := send(t, "GET", srv.URL, nil, Options{Timeout: 100 * time.Millisecond})
	if err == nil || !strings.Contains(err.Error(), "timed out") {
		t.Fatalf("err %v", err)
	}
}

func TestSendBodyCap(t *testing.T) {
	chunk := make([]byte, 1<<20)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		for i := 0; i < 51; i++ {
			if _, err := w.Write(chunk); err != nil {
				return
			}
		}
	}))
	defer srv.Close()
	res, err := send(t, "GET", srv.URL, nil, Options{Timeout: 30 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if !res.Truncated || res.Size != MaxBodyBytes || res.ContentType != "application/octet-stream" {
		t.Fatalf("%+v", res)
	}
}

func TestSendGzipCountsDecoded(t *testing.T) {
	const n = 3 << 20
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			http.Error(w, "no gzip", 400)
			return
		}
		w.Header().Set("Content-Encoding", "gzip")
		gz := gzip.NewWriter(w)
		_, _ = gz.Write(make([]byte, n))
		_ = gz.Close()
	}))
	defer srv.Close()
	res, err := send(t, "GET", srv.URL, nil, Options{Timeout: 10 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != 200 || res.Size != n || res.Truncated {
		t.Fatalf("%+v", res)
	}
}

func TestSendCheckHostBlocksRedirectTarget(t *testing.T) {
	var targetHits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { targetHits.Add(1) }))
	defer target.Close()
	first := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer first.Close()
	allowed := Origin(mustURL(t, first.URL))
	blocked := errors.New("blocked")
	var checked []string
	_, err := send(t, "GET", first.URL, nil, Options{Timeout: 5 * time.Second, CheckHost: func(u *url.URL) error {
		checked = append(checked, Origin(u))
		if Origin(u) != allowed {
			return blocked
		}
		return nil
	}})
	if !errors.Is(err, blocked) {
		t.Fatalf("err %v", err)
	}
	if targetHits.Load() != 0 || len(checked) != 2 {
		t.Fatalf("target hits %d, checked %v", targetHits.Load(), checked)
	}
}

func TestSendRejectsScheme(t *testing.T) {
	if _, err := send(t, "GET", "file:///etc/passwd", nil, Options{}); err == nil {
		t.Fatal("file scheme accepted")
	}
}

func TestSendTLSVerificationOn(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	defer srv.Close()
	_, err := send(t, "GET", srv.URL, nil, Options{Timeout: 5 * time.Second})
	if err == nil || hits.Load() != 0 {
		t.Fatalf("self-signed cert accepted: err=%v hits=%d", err, hits.Load())
	}
}

func TestSendPostBodyAndUserAgent(t *testing.T) {
	var gotBody, gotUA, gotMethod string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b := make([]byte, 100)
		n, _ := r.Body.Read(b)
		gotBody, gotUA, gotMethod = string(b[:n]), r.Header.Get("User-Agent"), r.Method
		w.WriteHeader(201)
	}))
	defer srv.Close()
	res, err := Send(context.Background(), &build.Built{Method: "POST", URL: srv.URL, Body: []byte("hi"), HasBody: true}, Options{Timeout: 5 * time.Second, UserAgent: "plainwire-test"})
	if err != nil || res.Status != 201 || gotBody != "hi" || gotUA != "plainwire-test" || gotMethod != "POST" {
		t.Fatalf("%v %+v %q %q", err, res, gotBody, gotUA)
	}
}

func TestNetworkErrorHeadlines(t *testing.T) {
	// Connection refused: a port nothing listens on.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	b := &build.Built{Method: "GET", URL: "http://" + addr + "/"}
	_, err = Send(context.Background(), b, Options{Timeout: 5 * time.Second})
	if err == nil || !strings.HasPrefix(err.Error(), "Connection refused by 127.0.0.1.") || !strings.Contains(err.Error(), "Detail: ") {
		t.Fatalf("refused headline: %v", err)
	}
	// DNS: .invalid never resolves (RFC 2606).
	b = &build.Built{Method: "GET", URL: "http://no-such-host.invalid/"}
	_, err = Send(context.Background(), b, Options{Timeout: 10 * time.Second})
	if err == nil || !strings.HasPrefix(err.Error(), "Could not find host no-such-host.invalid (DNS lookup failed).") {
		t.Fatalf("dns headline: %v", err)
	}
	// TLS: self-signed test server, verification on.
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer srv.Close()
	b = &build.Built{Method: "GET", URL: srv.URL}
	_, err = Send(context.Background(), b, Options{Timeout: 5 * time.Second})
	if err == nil || !strings.HasPrefix(err.Error(), "TLS/certificate check failed") {
		t.Fatalf("tls headline: %v", err)
	}
}
