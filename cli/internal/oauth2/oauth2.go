// Package oauth2 implements OAuth2 client credentials for the CLI, mirroring
// src/auth/oauth2.ts (docs/SCHEMA_PRELAUNCH.md section 1). BuildTokenRequest
// is pure and golden-tested against test/fixtures/parity/oauth2-token.json.
// Tokens live in memory for one run only; they are never logged or written.
package oauth2

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/build"
	"github.com/Shuraim66/plainwire/cli/internal/httpx"
	"github.com/Shuraim66/plainwire/cli/internal/model"
)

// Resolved holds the substituted settings (cache key and secret registration). Never shown.
type Resolved struct {
	TokenURL, ClientID, ClientSecret, Scope, Audience, ClientAuth string
	ExtraParams                                                   [][2]string
}

// TokenRequest is the token endpoint request.
type TokenRequest struct {
	Method      string
	URL         string
	Headers     []build.Header
	Body        string
	MissingVars []string
	Resolved    Resolved
}

// BuildTokenRequest substitutes variables and builds the token request.
func BuildTokenRequest(a *model.OAuth2, maps []model.VarMap) *TokenRequest {
	var missing []string
	sub := func(s string) string {
		out, m := model.Substitute(s, maps)
		for _, x := range m {
			if !has(missing, x) {
				missing = append(missing, x)
			}
		}
		return out
	}
	r := Resolved{
		TokenURL:     strings.TrimSpace(sub(a.TokenURL)),
		ClientID:     sub(a.ClientID),
		ClientSecret: sub(a.ClientSecret),
		Scope:        sub(a.Scope),
		Audience:     sub(a.Audience),
		ClientAuth:   a.ClientAuth,
	}
	if r.ClientAuth == "" {
		r.ClientAuth = "basic"
	}
	for _, kv := range a.ExtraParams {
		if kv.Enabled && strings.TrimSpace(kv.Name) != "" {
			r.ExtraParams = append(r.ExtraParams, [2]string{sub(kv.Name), sub(kv.Value)})
		}
	}
	headers := []build.Header{{Name: "Content-Type", Value: "application/x-www-form-urlencoded"}, {Name: "Accept", Value: "application/json"}}
	if r.ClientAuth == "basic" {
		headers = append(headers, build.Header{Name: "Authorization", Value: "Basic " + base64.StdEncoding.EncodeToString([]byte(r.ClientID+":"+r.ClientSecret))})
	}
	var body []string
	add := func(k, v string) { body = append(body, build.FormEncode(k)+"="+build.FormEncode(v)) }
	add("grant_type", "client_credentials")
	if r.ClientAuth == "body" {
		add("client_id", r.ClientID)
		add("client_secret", r.ClientSecret)
	}
	if r.Scope != "" {
		add("scope", r.Scope)
	}
	if r.Audience != "" {
		add("audience", r.Audience)
	}
	for _, kv := range r.ExtraParams {
		add(kv[0], kv[1])
	}
	return &TokenRequest{Method: "POST", URL: r.TokenURL, Headers: headers, Body: strings.Join(body, "&"), MissingVars: missing, Resolved: r}
}

func has(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// CacheKey is the SHA-256 of the resolved settings.
func CacheKey(t *TokenRequest) string {
	r := t.Resolved
	extra := r.ExtraParams
	if extra == nil {
		extra = [][2]string{}
	}
	data, _ := json.Marshal([]any{r.TokenURL, r.ClientID, r.ClientSecret, r.Scope, r.Audience, r.ClientAuth, extra})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// ExpirySkew is subtracted from expires_in.
const ExpirySkew = 30 * time.Second

type cached struct {
	token     string
	expiresAt time.Time // zero: valid until a 401
}

// Cache is a memory-only token cache for one run.
type Cache struct {
	mu  sync.Mutex
	m   map[string]cached
	Now func() time.Time
}

// NewCache returns an empty cache.
func NewCache() *Cache { return &Cache{m: map[string]cached{}, Now: time.Now} }

// Get returns a non-expired token.
func (c *Cache) Get(key string) (string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[key]
	if !ok {
		return "", false
	}
	if !e.expiresAt.IsZero() && !c.Now().Before(e.expiresAt) {
		delete(c.m, key)
		return "", false
	}
	return e.token, true
}

// Set stores a token; expiresIn < 0 means no expiry given.
func (c *Cache) Set(key, token string, expiresIn float64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e := cached{token: token}
	if expiresIn >= 0 {
		e.expiresAt = c.Now().Add(time.Duration(expiresIn*float64(time.Second)) - ExpirySkew)
	}
	c.m[key] = e
}

// Delete drops a token.
func (c *Cache) Delete(key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.m, key)
}

// Len is the number of cached tokens.
func (c *Cache) Len() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.m)
}

// Error is a token failure whose message never holds the body, secret or token.
type Error struct{ Msg string }

func (e *Error) Error() string { return e.Msg }

const prefix = "oauth2 token request failed"

var errorCodeRE = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)
var numericRE = regexp.MustCompile(`^\d+(\.\d+)?$`)

// ParseTokenResponse interprets a token endpoint response. expiresIn is -1 when absent.
func ParseTokenResponse(status int, body []byte) (token string, expiresIn float64, err error) {
	var o map[string]any
	if raw, derr := model.DecodeJSON(body); derr == nil {
		o, _ = raw.(map[string]any)
	}
	if status >= 200 && status < 300 && o != nil {
		if t, ok := o["access_token"].(string); ok && t != "" {
			expiresIn = -1
			switch e := o["expires_in"].(type) {
			case float64:
				if !math.IsInf(e, 0) && !math.IsNaN(e) {
					expiresIn = e
				}
			case string:
				if s := strings.TrimSpace(e); numericRE.MatchString(s) {
					if f, perr := parseFloat(s); perr == nil {
						expiresIn = f
					}
				}
			}
			return t, expiresIn, nil
		}
	}
	code := ""
	if o != nil {
		if e, ok := o["error"].(string); ok && errorCodeRE.MatchString(e) {
			code = " (" + e + ")"
		}
	}
	return "", -1, &Error{prefix + ": HTTP " + itoa(status) + code}
}

// Fetcher fetches tokens with the hardened sender.
type Fetcher struct {
	Timeout   time.Duration
	CheckHost func(*url.URL) error
	Transport httpTransport
	UserAgent string
	// AddSecret registers values with the redactor; Redact masks a string.
	AddSecret func(...string)
	Redact    func(string) string
}

// RegisterSecrets registers the client secret and Basic credential before
// anything can be printed.
func (f *Fetcher) RegisterSecrets(t *TokenRequest) {
	if f.AddSecret == nil {
		return
	}
	f.AddSecret(t.Resolved.ClientSecret)
	for _, h := range t.Headers {
		if h.Name == "Authorization" {
			f.AddSecret(strings.TrimPrefix(h.Value, "Basic "))
		}
	}
}

// Fetch POSTs the token request. Redirects are not followed (3xx = failure);
// the host policy, scheme allowlist, TLS verification and size cap apply.
func (f *Fetcher) Fetch(ctx context.Context, t *TokenRequest) (string, float64, error) {
	f.RegisterSecrets(t)
	b := &build.Built{Method: t.Method, URL: t.URL, Headers: t.Headers, Body: []byte(t.Body), HasBody: true}
	res, err := httpx.Send(ctx, b, httpx.Options{Timeout: f.Timeout, CheckHost: f.CheckHost, Transport: f.Transport, UserAgent: f.UserAgent, NoRedirects: true, KeepBody: true})
	if err != nil {
		msg := prefix + ": " + err.Error()
		if f.Redact != nil {
			msg = f.Redact(msg)
		}
		return "", -1, &Error{msg}
	}
	tok, exp, perr := ParseTokenResponse(res.Status, res.Body)
	if perr != nil {
		return "", -1, perr
	}
	if f.AddSecret != nil {
		f.AddSecret(tok)
	}
	return tok, exp, nil
}

type httpTransport = http.RoundTripper

func parseFloat(s string) (float64, error) { return strconv.ParseFloat(s, 64) }

func itoa(n int) string { return strconv.Itoa(n) }
