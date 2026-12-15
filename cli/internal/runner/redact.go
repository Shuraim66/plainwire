package runner

import (
	"net/url"
	"sort"
	"strings"
	"sync"

	"github.com/Shuraim66/plainwire/cli/internal/build"
	"github.com/Shuraim66/plainwire/cli/internal/model"
)

// Mask replaces secret values in output.
const Mask = "****"

// minSecretLen avoids masking trivially short values like "1" everywhere.
const minSecretLen = 3

// Redactor removes known secret values from any string before it is printed.
// Safe for concurrent use (parallel iterations share one).
type Redactor struct {
	mu      sync.RWMutex
	secrets []string
}

// NewRedactor returns an empty redactor.
func NewRedactor() *Redactor { return &Redactor{} }

// Add registers values that must never be printed.
func (r *Redactor) Add(values ...string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, v := range values {
		if len(v) < minSecretLen {
			continue
		}
		r.secrets = append(r.secrets, v)
		// Also catch the forms a value takes inside a URL or form body.
		for _, enc := range []string{url.QueryEscape(v), url.PathEscape(v), build.EncodeURIComponent(v), build.FormEncode(v)} {
			if enc != v {
				r.secrets = append(r.secrets, enc)
			}
		}
	}
	sort.SliceStable(r.secrets, func(i, j int) bool { return len(r.secrets[i]) > len(r.secrets[j]) })
}

// AddMap registers every value in m, or only secret-looking names when secretOnly.
func (r *Redactor) AddMap(m model.VarMap, secretOnly bool) {
	for k, v := range m {
		if !secretOnly || model.LooksSecret(k) {
			r.Add(v)
		}
	}
}

// Redact masks every registered secret in s.
func (r *Redactor) Redact(s string) string {
	if r == nil || s == "" {
		return s
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, sec := range r.secrets {
		if strings.Contains(s, sec) {
			s = strings.ReplaceAll(s, sec, Mask)
		}
	}
	return s
}

var alwaysSecretHeaders = map[string]bool{"authorization": true, "proxy-authorization": true, "cookie": true, "set-cookie": true}

// MaskHeader hides Authorization, cookies and secret-looking headers entirely,
// keeping only an auth scheme word like "Bearer". Other values are redacted.
func MaskHeader(name, value string, r *Redactor) string {
	l := strings.ToLower(name)
	if alwaysSecretHeaders[l] || model.LooksSecret(l) || strings.Contains(l, "key") {
		if sp := strings.IndexByte(value, ' '); (l == "authorization" || l == "proxy-authorization") && sp > 0 {
			return value[:sp] + " " + Mask
		}
		return Mask
	}
	return r.Redact(value)
}

// MaskURL redacts known secrets, userinfo, and secret-looking query params.
func MaskURL(raw string, r *Redactor) string {
	s := r.Redact(raw)
	u, err := url.Parse(s)
	if err != nil {
		return s
	}
	changed := false
	if u.User != nil {
		u.User = url.User(Mask)
		changed = true
	}
	if u.RawQuery != "" {
		parts := strings.Split(u.RawQuery, "&")
		for i, p := range parts {
			k, _, found := strings.Cut(p, "=")
			name, _ := url.QueryUnescape(k)
			if found && (model.LooksSecret(name) || strings.Contains(strings.ToLower(name), "key")) {
				parts[i] = k + "=" + Mask
				changed = true
			}
		}
		u.RawQuery = strings.Join(parts, "&")
	}
	if !changed {
		return s
	}
	return u.String()
}
