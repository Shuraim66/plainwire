// Package httpx sends built requests with the standard library, mirroring the
// extension's hardened sender (src/http/send.ts): manual redirects (max 10),
// cross-origin redirects keep only safe headers, https->http downgrades are
// refused, only http/https, 50 MB decoded body cap, TLS verification on unless
// a request explicitly sets settings.verifySsl = false (Options.InsecureSkipVerify).
package httpx

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"syscall"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/build"
)

// MaxBodyBytes caps the decoded response body that is read.
const MaxBodyBytes = 50 * 1024 * 1024

// MaxRedirects is the maximum number of redirect hops followed.
const MaxRedirects = 10

// crossOriginSafe headers survive a redirect to another origin; everything
// else (auth, API keys, cookies, custom headers) is dropped.
var crossOriginSafe = map[string]bool{"accept": true, "accept-language": true, "user-agent": true, "content-type": true, "cache-control": true}

// Response is what the runner needs from a response.
type Response struct {
	Status      int
	Headers     http.Header
	ContentType string
	Size        int64
	Truncated   bool
	Duration    time.Duration
	FinalURL    string
	Hops        int
	// Body is the decoded body (up to MaxBodyBytes), only when Options.KeepBody.
	Body []byte
}

// Options controls a send.
type Options struct {
	Timeout time.Duration
	// CheckHost is called for the first URL and for every redirect target;
	// a non-nil error aborts before anything is sent to that origin.
	CheckHost func(u *url.URL) error
	// Transport overrides the round tripper (tests). Nil uses a clone of
	// http.DefaultTransport.
	Transport http.RoundTripper
	// InsecureSkipVerify turns TLS certificate verification off for this send
	// only (per-request settings.verifySsl = false). Callers must warn.
	InsecureSkipVerify bool
	// ClientCerts are presented in the TLS handshake (settings.clientCert).
	ClientCerts []tls.Certificate
	// RootCAs replaces the trusted roots when non-nil (system roots plus
	// settings.clientCert.ca, built by the caller).
	RootCAs *x509.CertPool
	// MaxRedirects overrides MaxRedirects when non-nil.
	MaxRedirects *int
	UserAgent    string
	// NoRedirects returns a 3xx response as-is instead of following it
	// (used for the OAuth2 token endpoint).
	NoRedirects bool
	// KeepBody keeps the response body in Response.Body.
	KeepBody bool
	// Jar, when set, adds matching cookies on every hop (looked up per hop
	// URL, so a cross-domain redirect never receives the first host's
	// cookies) and stores Set-Cookie from every hop. A manual Cookie header
	// wins per cookie name; jar cookies with other names are appended.
	Jar http.CookieJar
}

// CheckScheme allows only http and https.
func CheckScheme(u *url.URL) error {
	if u.Scheme != "http" && u.Scheme != "https" {
		return fmt.Errorf("unsupported URL scheme %q - only http and https are allowed", u.Scheme+":")
	}
	return nil
}

// Origin returns scheme://host[:port] with default ports omitted, lowercased.
func Origin(u *url.URL) string {
	host := strings.ToLower(u.Hostname())
	port := u.Port()
	if (u.Scheme == "http" && port == "80") || (u.Scheme == "https" && port == "443") {
		port = ""
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if port != "" {
		host += ":" + port
	}
	return strings.ToLower(u.Scheme) + "://" + host
}

// Hop is the next leg of a redirect chain.
type Hop struct {
	URL     *url.URL
	Method  string
	Headers []build.Header
	Body    []byte
	HasBody bool
}

// RedirectHop decides the next request after a 3xx with Location. Exported for tests.
func RedirectHop(from *url.URL, location string, status int, method string, headers []build.Header, body []byte, hasBody bool) (*Hop, error) {
	to, err := from.Parse(location)
	if err != nil {
		return nil, fmt.Errorf("invalid redirect location: %v", err)
	}
	if err := CheckScheme(to); err != nil {
		return nil, err
	}
	if from.Scheme == "https" && to.Scheme == "http" {
		return nil, fmt.Errorf("refused redirect from https to http (%s)", Origin(to))
	}
	next := append([]build.Header(nil), headers...)
	if Origin(to) != Origin(from) {
		next = next[:0:0]
		for _, h := range headers {
			if crossOriginSafe[strings.ToLower(h.Name)] {
				next = append(next, h)
			}
		}
	}
	h := &Hop{URL: to, Method: method, Headers: next, Body: body, HasBody: hasBody}
	if status == 303 || ((status == 301 || status == 302) && method == "POST") {
		if method != "HEAD" {
			h.Method = "GET"
		}
		h.Body, h.HasBody = nil, false
		kept := h.Headers[:0:0]
		for _, x := range h.Headers {
			if l := strings.ToLower(x.Name); l != "content-type" && l != "content-length" {
				kept = append(kept, x)
			}
		}
		h.Headers = kept
	}
	return h, nil
}

// Send executes b. Network errors and timeouts are returned as errors with a
// short reason; the caller turns them into a failed result.
func Send(ctx context.Context, b *build.Built, opts Options) (*Response, error) {
	if msg := build.HeaderProblem(b.Headers); msg != "" {
		return nil, errors.New(msg)
	}
	if opts.Timeout <= 0 {
		opts.Timeout = 30 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, opts.Timeout)
	defer cancel()
	started := time.Now()

	rt := opts.Transport
	custom := opts.InsecureSkipVerify || len(opts.ClientCerts) > 0 || opts.RootCAs != nil
	var base *http.Transport
	if rt == nil {
		base = http.DefaultTransport.(*http.Transport).Clone()
		base.Proxy = http.ProxyFromEnvironment
	} else if t, ok := rt.(*http.Transport); ok && custom {
		base = t.Clone()
	}
	if base != nil {
		if custom {
			cfg := &tls.Config{}
			if base.TLSClientConfig != nil {
				cfg = base.TLSClientConfig.Clone()
			}
			if opts.InsecureSkipVerify {
				cfg.InsecureSkipVerify = true // #nosec G402 -- explicit per-request opt-in, warned loudly
			}
			if len(opts.ClientCerts) > 0 {
				cfg.Certificates = opts.ClientCerts
			}
			if opts.RootCAs != nil {
				cfg.RootCAs = opts.RootCAs
			}
			base.TLSClientConfig = cfg
		}
		rt = base
	}
	maxRedirects := MaxRedirects
	if opts.MaxRedirects != nil {
		maxRedirects = *opts.MaxRedirects
	}
	client := &http.Client{
		Transport:     rt,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}

	u, err := url.Parse(b.URL)
	if err != nil {
		return nil, fmt.Errorf("invalid URL: %v", err)
	}
	if err := CheckScheme(u); err != nil {
		return nil, err
	}
	method, headers, body, hasBody := b.Method, b.Headers, b.Body, b.HasBody
	for hop := 0; ; hop++ {
		if opts.CheckHost != nil {
			if err := opts.CheckHost(u); err != nil {
				return nil, err
			}
		}
		var rd io.Reader
		if hasBody {
			rd = bytes.NewReader(body)
		}
		req, err := http.NewRequestWithContext(ctx, method, u.String(), rd)
		if err != nil {
			return nil, fmt.Errorf("invalid request: %v", err)
		}
		if !hasBody {
			req.Body, req.ContentLength = nil, 0
		}
		for _, h := range headers {
			if strings.EqualFold(h.Name, "host") {
				req.Host = h.Value
				continue
			}
			req.Header.Add(h.Name, h.Value)
		}
		if opts.Jar != nil {
			MergeCookies(req.Header, opts.Jar.Cookies(u))
		}
		if req.Header.Get("User-Agent") == "" && opts.UserAgent != "" {
			req.Header.Set("User-Agent", opts.UserAgent)
		}
		res, err := client.Do(req)
		if err != nil {
			return nil, netReason(ctx, err, opts.Timeout)
		}
		if opts.Jar != nil {
			if rc := res.Cookies(); len(rc) > 0 {
				opts.Jar.SetCookies(u, rc)
			}
		}
		loc := res.Header.Get("Location")
		if opts.NoRedirects || res.StatusCode < 300 || res.StatusCode > 399 || res.StatusCode == 304 || loc == "" {
			return finish(ctx, res, started, u, hop, opts)
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64*1024))
		res.Body.Close()
		if hop >= maxRedirects {
			return nil, fmt.Errorf("too many redirects (more than %d)", maxRedirects)
		}
		next, err := RedirectHop(u, loc, res.StatusCode, method, headers, body, hasBody)
		if err != nil {
			return nil, err
		}
		u, method, headers, body, hasBody = next.URL, next.Method, next.Headers, next.Body, next.HasBody
	}
}

func finish(ctx context.Context, res *http.Response, started time.Time, u *url.URL, hops int, opts Options) (*Response, error) {
	defer res.Body.Close()
	timeout := opts.Timeout
	// Go's transport transparently gunzips when it added Accept-Encoding
	// itself, so counting here counts decoded bytes, like the extension.
	var sink io.Writer = io.Discard
	var kept bytes.Buffer
	if opts.KeepBody {
		sink = &kept
	}
	n, err := io.Copy(sink, io.LimitReader(res.Body, MaxBodyBytes+1))
	truncated := n > MaxBodyBytes
	if truncated {
		n = MaxBodyBytes
		if opts.KeepBody {
			kept.Truncate(MaxBodyBytes)
		}
	} else if err != nil {
		return nil, netReason(ctx, err, timeout)
	}
	return &Response{
		Status:      res.StatusCode,
		Headers:     res.Header,
		ContentType: res.Header.Get("Content-Type"),
		Size:        n,
		Truncated:   truncated,
		Duration:    time.Since(started),
		FinalURL:    u.String(),
		Hops:        hops,
		Body:        kept.Bytes(),
	}, nil
}

func netReason(ctx context.Context, err error, timeout time.Duration) error {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return fmt.Errorf("timed out after %s", timeout)
	}
	var ue *url.Error
	host := ""
	if errors.As(err, &ue) {
		if u, perr := url.Parse(ue.URL); perr == nil {
			host = u.Hostname()
		}
		err = ue.Err
	}
	detail := err.Error()
	var oe *net.OpError
	if errors.As(err, &oe) && oe.Err != nil {
		detail = fmt.Sprintf("%s: %v", oe.Op, oe.Err)
	}
	if head := friendlyHeadline(err, host); head != "" {
		return fmt.Errorf("%s Detail: %s", head, detail)
	}
	return errors.New(detail)
}

// friendlyHeadline mirrors friendlyNetworkError in src/http/send.ts: a plain
// language first sentence, the Go error text kept as detail.
func friendlyHeadline(err error, host string) string {
	at := ""
	if host != "" {
		at = " " + host
	}
	var dnsErr *net.DNSError
	var unknownCA x509.UnknownAuthorityError
	var hostErr x509.HostnameError
	var invalid x509.CertificateInvalidError
	var tlsVerify *tls.CertificateVerificationError
	var recHdr tls.RecordHeaderError
	switch {
	case errors.As(err, &dnsErr):
		return "Could not find host" + at + " (DNS lookup failed). Check the URL or your network."
	case errors.Is(err, syscall.ECONNREFUSED):
		if at != "" {
			return "Connection refused by" + at + ". Is the server running on that port?"
		}
		return "Connection refused. Is the server running on that port?"
	case errors.Is(err, syscall.ETIMEDOUT) || isTimeout(err):
		if at != "" {
			return "Connection timed out reaching" + at + ". The server did not answer."
		}
		return "Connection timed out. The server did not answer."
	case errors.Is(err, syscall.ECONNRESET) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF):
		return "The connection was closed by the server before a response arrived."
	case errors.Is(err, syscall.EHOSTUNREACH) || errors.Is(err, syscall.ENETUNREACH):
		if at != "" {
			return "Network unreachable for" + at + ". Check your connection or VPN."
		}
		return "Network unreachable. Check your connection or VPN."
	case errors.As(err, &unknownCA), errors.As(err, &hostErr), errors.As(err, &invalid), errors.As(err, &tlsVerify):
		return "TLS/certificate check failed: the server certificate is not trusted for this host. Verification stays on; fix the certificate, or turn verification off for this request only if you trust the network."
	case errors.As(err, &recHdr):
		return "TLS handshake failed: the server did not answer with TLS. Is it plain http?"
	}
	return ""
}

func isTimeout(err error) bool {
	var ne net.Error
	return errors.As(err, &ne) && ne.Timeout()
}

// MergeCookies adds jar cookies to h. A manual Cookie header wins per cookie
// name (same precedence as the extension, src/http/cookies.ts mergeCookieHeader).
func MergeCookies(h http.Header, jar []*http.Cookie) {
	if len(jar) == 0 {
		return
	}
	manual := strings.TrimSpace(h.Get("Cookie"))
	names := map[string]bool{}
	for _, p := range strings.Split(manual, ";") {
		if n, _, _ := strings.Cut(p, "="); strings.TrimSpace(n) != "" {
			names[strings.TrimSpace(n)] = true
		}
	}
	var extra []string
	for _, c := range jar {
		if !names[c.Name] {
			extra = append(extra, c.Name+"="+c.Value)
		}
	}
	if len(extra) == 0 {
		return
	}
	manual = strings.TrimRight(manual, "; ")
	if manual != "" {
		manual += "; "
	}
	h.Set("Cookie", manual+strings.Join(extra, "; "))
}
