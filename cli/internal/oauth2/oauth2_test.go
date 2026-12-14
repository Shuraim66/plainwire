package oauth2

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/model"
)

// Golden cases shared with the extension (src/auth/oauth2.ts buildTokenRequest).
const parityFile = "../../../test/fixtures/parity/oauth2-token.json"

type parity struct {
	Vars  map[string]string `json:"vars"`
	Cases []struct {
		Name  string          `json:"name"`
		Auth  json.RawMessage `json:"auth"`
		Token struct {
			Method      string      `json:"method"`
			URL         string      `json:"url"`
			Headers     [][2]string `json:"headers"`
			Body        string      `json:"body"`
			MissingVars []string    `json:"missingVars"`
		} `json:"token"`
	} `json:"cases"`
	Invalid []struct {
		Auth  json.RawMessage `json:"auth"`
		Error string          `json:"error"`
	} `json:"invalid"`
}

func loadParity(t *testing.T) parity {
	t.Helper()
	data, err := os.ReadFile(parityFile)
	if err != nil {
		t.Fatalf("parity fixture: %v", err)
	}
	var p parity
	if err := json.Unmarshal(data, &p); err != nil {
		t.Fatal(err)
	}
	return p
}

func parseAuth(t *testing.T, raw json.RawMessage) (*model.Request, error) {
	t.Helper()
	return model.ParseRequest([]byte(`{"kind":"request","version":1,"auth":` + string(raw) + `}`))
}

func TestParityTokenRequest(t *testing.T) {
	p := loadParity(t)
	if len(p.Cases) == 0 {
		t.Fatal("no cases")
	}
	for _, c := range p.Cases {
		t.Run(c.Name, func(t *testing.T) {
			req, err := parseAuth(t, c.Auth)
			if err != nil {
				t.Fatal(err)
			}
			tr := BuildTokenRequest(req.Auth.OAuth2, []model.VarMap{p.Vars})
			missing := tr.MissingVars
			if missing == nil {
				missing = []string{}
			}
			if !reflect.DeepEqual(missing, c.Token.MissingVars) {
				t.Fatalf("missing %v, want %v", missing, c.Token.MissingVars)
			}
			if len(c.Token.MissingVars) > 0 {
				return
			}
			var hs [][2]string
			for _, h := range tr.Headers {
				hs = append(hs, [2]string{h.Name, h.Value})
			}
			if tr.Method != c.Token.Method || tr.URL != c.Token.URL || tr.Body != c.Token.Body || !reflect.DeepEqual(hs, c.Token.Headers) {
				t.Errorf("got %s %s %v %q\nwant %s %s %v %q", tr.Method, tr.URL, hs, tr.Body, c.Token.Method, c.Token.URL, c.Token.Headers, c.Token.Body)
			}
		})
	}
}

func TestParityInvalid(t *testing.T) {
	for i, c := range loadParity(t).Invalid {
		_, err := parseAuth(t, c.Auth)
		if err == nil || err.Error() != c.Error {
			t.Errorf("invalid %d: got %v, want %q", i, err, c.Error)
		}
	}
}

func TestParseTokenResponse(t *testing.T) {
	cases := []struct {
		status int
		body   string
		tok    string
		exp    float64
		err    string
	}{
		{200, `{"access_token":"abc","expires_in":3600}`, "abc", 3600, ""},
		{200, `{"access_token":"abc","expires_in":" 60 "}`, "abc", 60, ""},
		{200, `{"access_token":"abc","expires_in":"soon"}`, "abc", -1, ""},
		{200, `{"access_token":"abc"}`, "abc", -1, ""},
		{200, `{"access_token":""}`, "", -1, "oauth2 token request failed: HTTP 200"},
		{200, `not json`, "", -1, "oauth2 token request failed: HTTP 200"},
		{400, `{"error":"invalid_client","error_description":"secret s3cr3t wrong"}`, "", -1, "oauth2 token request failed: HTTP 400 (invalid_client)"},
		{400, `{"error":"has spaces s3cr3t"}`, "", -1, "oauth2 token request failed: HTTP 400"},
		{302, `{"access_token":"abc"}`, "", -1, "oauth2 token request failed: HTTP 302"},
	}
	for _, c := range cases {
		tok, exp, err := ParseTokenResponse(c.status, []byte(c.body))
		msg := ""
		if err != nil {
			msg = err.Error()
		}
		if tok != c.tok || exp != c.exp || msg != c.err {
			t.Errorf("%d %s: got %q %v %q", c.status, c.body, tok, exp, msg)
		}
	}
}

func TestCacheExpiry(t *testing.T) {
	now := time.Unix(1000, 0)
	c := NewCache()
	c.Now = func() time.Time { return now }
	c.Set("k", "t1", 60)
	c.Set("forever", "t2", -1)
	now = now.Add(29 * time.Second)
	if v, ok := c.Get("k"); !ok || v != "t1" {
		t.Fatal("expired too early")
	}
	now = now.Add(time.Second) // 60 - 30 s skew
	if _, ok := c.Get("k"); ok {
		t.Fatal("not expired after expires_in - 30s")
	}
	now = now.Add(1000 * time.Hour)
	if _, ok := c.Get("forever"); !ok {
		t.Fatal("token without expires_in must stay until a 401")
	}
	c.Delete("forever")
	if c.Len() != 0 {
		t.Fatal("delete")
	}
}

func TestCacheKeyDiffers(t *testing.T) {
	a := &model.OAuth2{TokenURL: "https://a/t", ClientID: "c", ClientSecret: "s", ClientAuth: "basic"}
	b := *a
	b.Scope = "x"
	if CacheKey(BuildTokenRequest(a, nil)) == CacheKey(BuildTokenRequest(&b, nil)) {
		t.Fatal("scope must change the key")
	}
	if CacheKey(BuildTokenRequest(a, nil)) != CacheKey(BuildTokenRequest(a, nil)) {
		t.Fatal("key not stable")
	}
}

func TestFetchNoRedirectAndHostCheck(t *testing.T) {
	var hits int
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		_, _ = w.Write([]byte(`{"access_token":"redirected-token"}`))
	}))
	defer target.Close()
	redir := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer redir.Close()

	var secrets []string
	f := &Fetcher{AddSecret: func(v ...string) { secrets = append(secrets, v...) }}
	tr := BuildTokenRequest(&model.OAuth2{TokenURL: redir.URL, ClientID: "id", ClientSecret: "the-secret", ClientAuth: "basic"}, nil)
	_, _, err := f.Fetch(context.Background(), tr)
	if err == nil || err.Error() != "oauth2 token request failed: HTTP 307" || hits != 0 {
		t.Fatalf("redirect followed or wrong error: %v hits=%d", err, hits)
	}
	if len(secrets) < 2 || secrets[0] != "the-secret" {
		t.Fatalf("secrets not registered: %v", secrets)
	}

	f.CheckHost = func(u *url.URL) error {
		return &Error{"host " + u.Host + " is not in --allow-host (not sent)"}
	}
	tr = BuildTokenRequest(&model.OAuth2{TokenURL: target.URL, ClientID: "id", ClientSecret: "the-secret", ClientAuth: "body"}, nil)
	_, _, err = f.Fetch(context.Background(), tr)
	if err == nil || !strings.Contains(err.Error(), "not in --allow-host") || hits != 0 {
		t.Fatalf("host check not applied: %v hits=%d", err, hits)
	}
}
