package cli_test

// End-to-end: OAuth2 client credentials and declarative assertions against
// local httptest servers (token endpoint and API on different origins).

import (
	"encoding/base64"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

const (
	oauthClientSecret = "e2e-client-s3cret!&="
	oauthTokenPrefix  = "e2e-access-token-value-"
)

type oauthServers struct {
	mu         sync.Mutex
	tokenCalls int
	apiCalls   int
	issued     []string
	valid      map[string]bool
	revokeNext bool   // the next API call with a valid token answers 401 and revokes it
	lastForm   string // last token request body
	sawAuth    []string
	token, api *httptest.Server
}

func newOAuthServers(t *testing.T) *oauthServers {
	s := &oauthServers{valid: map[string]bool{}}
	s.token = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		_ = r.ParseForm()
		s.lastForm = r.PostForm.Encode()
		id, secret, ok := r.BasicAuth()
		if !ok {
			id, secret = r.PostForm.Get("client_id"), r.PostForm.Get("client_secret")
		}
		if r.URL.Path != "/token" || r.Method != "POST" || id != "cli-app" || secret != oauthClientSecret || r.PostForm.Get("grant_type") != "client_credentials" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(401)
			fmt.Fprintf(w, `{"error":"invalid_client","error_description":"bad secret %s"}`, secret)
			return
		}
		s.tokenCalls++
		tok := fmt.Sprintf("%s%d-xyz", oauthTokenPrefix, s.tokenCalls)
		s.issued = append(s.issued, tok)
		s.valid[tok] = true
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"access_token":%q,"token_type":"Bearer","expires_in":3600}`, tok)
	}))
	t.Cleanup(s.token.Close)
	s.api = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.apiCalls++
		auth := r.Header.Get("Authorization")
		s.sawAuth = append(s.sawAuth, auth)
		tok := strings.TrimPrefix(auth, "Bearer ")
		if len(r.Header.Values("Authorization")) != 1 || !s.valid[tok] {
			w.WriteHeader(401)
			return
		}
		if s.revokeNext {
			s.revokeNext = false
			delete(s.valid, tok)
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"items":[{"id":1,"name":"a"},{"id":2,"name":"b"}],"echo":%q,"access_token":%q}`, tok, tok)
	}))
	t.Cleanup(s.api.Close)
	return s
}

func oauthProject(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.CopyFS(dir, os.DirFS("testdata/e2e-oauth")); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(dir, "dotenv.txt"), filepath.Join(dir, ".env")); err != nil {
		t.Fatal(err)
	}
	return dir
}

// assertNoSecrets checks that no client secret, Basic credential or issued
// token appears in any output, in raw or encoded form.
func (s *oauthServers) assertNoSecrets(t *testing.T, what, out string) {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	basic := base64.StdEncoding.EncodeToString([]byte("cli-app:" + oauthClientSecret))
	forbidden := []string{oauthClientSecret, "e2e-client-s3cret", basic, oauthTokenPrefix}
	forbidden = append(forbidden, s.issued...)
	for _, f := range forbidden {
		if strings.Contains(out, f) {
			t.Errorf("%s output contains secret %q:\n%s", what, f, out)
		}
	}
}

func TestEndToEndOAuth2(t *testing.T) {
	if testing.Short() {
		t.Skip("builds the binary")
	}
	bin := buildBinary(t)
	s := newOAuthServers(t)
	dir := oauthProject(t)
	vars := []string{"--var", "baseUrl=" + s.api.URL, "--var", "idpUrl=" + s.token.URL}
	args := func(extra ...string) []string { return append(append([]string{"run"}, extra...), vars...) }

	// 1. All pass; one token fetched and reused by the second request (per-run cache).
	out, code := run(t, bin, dir, args("api/ok", "--verbose", "--allow-host", s.api.URL, "--allow-host", s.token.URL)...)
	if code != 0 {
		t.Fatalf("exit %d\n%s", code, out)
	}
	if s.tokenCalls != 1 || s.apiCalls != 2 {
		t.Fatalf("token calls %d api calls %d, want 1 and 2", s.tokenCalls, s.apiCalls)
	}
	if want := "grant_type=client_credentials&resource=api&scope=read"; s.lastForm != want {
		t.Errorf("token form %q, want %q", s.lastForm, want)
	}
	for _, a := range s.sawAuth {
		if a != "Bearer "+s.issued[0] {
			t.Errorf("api saw Authorization %q (user header must be replaced)", a)
		}
	}
	if !strings.Contains(out, "Authorization: Bearer ****") {
		t.Errorf("verbose output should show masked bearer:\n%s", out)
	}
	s.assertNoSecrets(t, "table", out)

	// 2. 401 -> drop token, fetch a new one, retry once.
	s.mu.Lock()
	s.revokeNext, s.tokenCalls, s.apiCalls, s.sawAuth = true, 0, 0, nil
	s.mu.Unlock()
	out, code = run(t, bin, dir, args("api/ok/data.json", "--reporter", "json")...)
	if code != 0 {
		t.Fatalf("401 refresh: exit %d\n%s", code, out)
	}
	if s.tokenCalls != 2 || s.apiCalls != 2 || s.sawAuth[0] == s.sawAuth[1] {
		t.Fatalf("401 refresh: token calls %d api calls %d auth %v", s.tokenCalls, s.apiCalls, s.sawAuth)
	}
	if !strings.Contains(out, "retried once after 401") {
		t.Errorf("retry note missing:\n%s", out)
	}
	s.assertNoSecrets(t, "json", out)

	// 3. Only one retry: every API call answers 401.
	s.mu.Lock()
	s.tokenCalls, s.apiCalls = 0, 0
	s.valid = map[string]bool{}
	s.mu.Unlock()
	blocker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(401) }))
	defer blocker.Close()
	out, code = run(t, bin, dir, "run", "api/ok/data.json", "--var", "baseUrl="+blocker.URL, "--var", "idpUrl="+s.token.URL)
	if code != 1 || s.tokenCalls != 2 {
		t.Fatalf("always-401: exit %d token calls %d\n%s", code, s.tokenCalls, out)
	}
	s.assertNoSecrets(t, "table", out)

	// 4. Host pinning applies to the token endpoint: nothing is sent anywhere.
	s.mu.Lock()
	s.tokenCalls, s.apiCalls = 0, 0
	s.mu.Unlock()
	out, code = run(t, bin, dir, args("api/ok", "--allow-host", s.api.URL)...)
	if code != 1 || s.tokenCalls != 0 || s.apiCalls != 0 || !strings.Contains(out, "oauth2 token request failed: host "+s.token.URL+" is not in --allow-host") {
		t.Fatalf("token host pin: exit %d token %d api %d\n%s", code, s.tokenCalls, s.apiCalls, out)
	}
	// Request host blocked: no token fetched either.
	out, code = run(t, bin, dir, args("api/ok", "--allow-host", s.token.URL)...)
	if code != 1 || s.tokenCalls != 0 || s.apiCalls != 0 || !strings.Contains(out, "not in --allow-host") {
		t.Fatalf("api host pin: exit %d token %d api %d\n%s", code, s.tokenCalls, s.apiCalls, out)
	}

	// 5. Wrong secret: error has the code, never the body or the secret.
	out, code = run(t, bin, dir, append(args("api/ok/data.json", "--reporter", "junit"), "--var", "CLIENT_SECRET=wrong-secret-value")...)
	if code != 1 || !strings.Contains(out, "oauth2 token request failed: HTTP 401 (invalid_client)") || strings.Contains(out, "bad secret") || strings.Contains(out, "wrong-secret-value") {
		t.Fatalf("bad secret: exit %d\n%s", code, out)
	}

	// 6. Unresolved oauth2 variable: nothing sent, even with --allow-unresolved.
	s.mu.Lock()
	s.tokenCalls, s.apiCalls = 0, 0
	s.mu.Unlock()
	out, code = run(t, bin, dir, "run", "api/ok/data.json", "--allow-unresolved", "--var", "baseUrl="+s.api.URL)
	if code != 1 || s.tokenCalls != 0 || s.apiCalls != 0 || !strings.Contains(out, "unresolved: {{idpUrl}}") {
		t.Fatalf("unresolved: exit %d token %d api %d\n%s", code, s.tokenCalls, s.apiCalls, out)
	}
}

func TestEndToEndAssertions(t *testing.T) {
	if testing.Short() {
		t.Skip("builds the binary")
	}
	bin := buildBinary(t)
	s := newOAuthServers(t)
	dir := oauthProject(t)
	vars := []string{"--var", "baseUrl=" + s.api.URL, "--var", "idpUrl=" + s.token.URL}

	wantChecks := []string{
		"json $.items[0].id equals: expected 99, received 1",
		"json $.echo equals: expected \"nope\", received \"****\"",
		"header x-missing exists: expected exists, received missing",
		"body contains: expected \"{{NOT_SET}}\", received unresolved variable",
	}

	// Table: failing checks on their own lines, short reason column.
	out, code := run(t, bin, dir, append([]string{"run", "api/fail", "--verbose"}, vars...)...)
	if code != 1 {
		t.Fatalf("exit %d\n%s", code, out)
	}
	for _, w := range wantChecks {
		if !strings.Contains(out, "    x "+w) {
			t.Errorf("table missing %q:\n%s", w, out)
		}
	}
	if !strings.Contains(out, "4 of 6 checks failed") || strings.Contains(out, "x json $.items type") {
		t.Errorf("table summary wrong:\n%s", out)
	}
	s.assertNoSecrets(t, "table", out)

	// JSON: every check with expected/received; secret-looking path masked.
	out, code = run(t, bin, dir, append([]string{"run", "api/fail", "--reporter", "json"}, vars...)...)
	if code != 1 {
		t.Fatalf("exit %d\n%s", code, out)
	}
	s.assertNoSecrets(t, "json", out)
	var rep struct {
		Results []struct {
			Passed     bool   `json:"passed"`
			Expected   string `json:"expected"`
			Reason     string `json:"reason"`
			Assertions []struct {
				Label, Expected, Received string
				Passed                    bool
			} `json:"assertions"`
		} `json:"results"`
	}
	if err := json.Unmarshal([]byte(out[strings.Index(out, "{"):]), &rep); err != nil {
		t.Fatalf("json: %v\n%s", err, out)
	}
	r := rep.Results[0]
	if r.Passed || r.Expected != "2xx" || len(r.Assertions) != 6 {
		t.Fatalf("json result: %+v", r)
	}
	if a := r.Assertions[2]; a.Label != "json $.access_token exists" || !a.Passed || a.Expected != "<masked>" || a.Received != "<masked>" {
		t.Errorf("masked check: %+v", a)
	}
	for _, w := range wantChecks {
		if !strings.Contains(r.Reason, w) {
			t.Errorf("json reason missing %q: %s", w, r.Reason)
		}
	}

	// JUnit: failure message and text list the failing checks.
	report := filepath.Join(dir, "out.xml")
	out, code = run(t, bin, dir, append([]string{"run", "api/fail", "--reporter", "junit", "--output", report}, vars...)...)
	if code != 1 {
		t.Fatalf("exit %d\n%s", code, out)
	}
	data, err := os.ReadFile(report)
	if err != nil {
		t.Fatal(err)
	}
	s.assertNoSecrets(t, "junit", string(data)+out)
	var j struct {
		Cases []struct {
			Failure *struct {
				Message string `xml:"message,attr"`
				Type    string `xml:"type,attr"`
				Text    string `xml:",chardata"`
			} `xml:"failure"`
		} `xml:"testsuite>testcase"`
	}
	if err := xml.Unmarshal(data, &j); err != nil {
		t.Fatal(err)
	}
	f := j.Cases[0].Failure
	if f == nil || f.Type != "assertion" {
		t.Fatalf("junit failure: %+v\n%s", f, data)
	}
	for _, w := range wantChecks {
		if !strings.Contains(f.Message, w) || !strings.Contains(f.Text, w) {
			t.Errorf("junit missing %q:\n%s", w, data)
		}
	}
}
