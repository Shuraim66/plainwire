package httpx

import (
	"context"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/build"
)

func sendJar(t *testing.T, jar http.CookieJar, method, u string, hs ...build.Header) *Response {
	t.Helper()
	res, err := Send(context.Background(), &build.Built{Method: method, URL: u, Headers: hs}, Options{Timeout: 5 * time.Second, Jar: jar})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func TestJarStoresAndSendsManualWins(t *testing.T) {
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Header.Get("Cookie"))
		if r.URL.Path == "/login" {
			w.Header().Add("Set-Cookie", "sid=S1; Path=/")
			w.Header().Add("Set-Cookie", "pref=dark; Path=/")
		}
	}))
	defer srv.Close()
	jar, _ := cookiejar.New(nil)
	sendJar(t, jar, "POST", srv.URL+"/login")
	sendJar(t, jar, "GET", srv.URL+"/me", build.Header{Name: "Cookie", Value: "pref=light"})
	if seen[0] != "" {
		t.Fatalf("first request sent cookies")
	}
	if !strings.HasPrefix(seen[1], "pref=light; ") || !strings.Contains(seen[1], "sid=S1") || strings.Contains(seen[1], "pref=dark") {
		t.Fatalf("precedence wrong: %q", seen[1])
	}
}

func TestJarNoCrossDomainLeakOnRedirect(t *testing.T) {
	var evilCookie = "unset"
	evil := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { evilCookie = r.Header.Get("Cookie") }))
	defer evil.Close()
	evilURL := strings.Replace(evil.URL, "127.0.0.1", "localhost", 1)
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.SetCookie(w, &http.Cookie{Name: "sid", Value: "FROM_REDIRECT", Path: "/"})
		http.Redirect(w, r, evilURL+"/x", http.StatusFound)
	}))
	defer origin.Close()
	jar, _ := cookiejar.New(nil)
	sendJar(t, jar, "GET", origin.URL+"/go", build.Header{Name: "Cookie", Value: "manual=1"})
	if evilCookie != "" {
		t.Fatalf("cookies leaked cross-domain: %q", evilCookie)
	}
	if got := jar.Cookies(mustURL(t, origin.URL)); len(got) != 1 || got[0].Name != "sid" {
		t.Fatalf("redirect Set-Cookie not stored")
	}
}

func TestMergeCookies(t *testing.T) {
	h := http.Header{}
	MergeCookies(h, []*http.Cookie{{Name: "a", Value: "1"}})
	if h.Get("Cookie") != "a=1" {
		t.Fatal(h.Get("Cookie"))
	}
	h.Set("Cookie", "a=manual")
	MergeCookies(h, []*http.Cookie{{Name: "a", Value: "jar"}, {Name: "b", Value: "2"}})
	if h.Get("Cookie") != "a=manual; b=2" {
		t.Fatal(h.Get("Cookie"))
	}
}
