package httpx

// The CLI's sends honour HTTP_PROXY / HTTPS_PROXY / NO_PROXY (Transport.Proxy =
// http.ProxyFromEnvironment). Go reads those variables once per process, so
// each case runs this test binary again as a child with the variables set.

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/build"
)

func TestEnvProxyChild(t *testing.T) {
	target := os.Getenv("PW_PROXY_CHILD_URL")
	if target == "" {
		t.Skip("child process only")
	}
	res, err := Send(context.Background(), &build.Built{Method: "GET", URL: target}, Options{Timeout: 5 * time.Second, KeepBody: true, InsecureSkipVerify: os.Getenv("PW_PROXY_CHILD_INSECURE") == "1"})
	if err != nil {
		fmt.Printf("RESULT err=%v\n", err)
		return
	}
	fmt.Printf("RESULT %d %s\n", res.Status, res.Body)
}

func runChild(t *testing.T, target string, insecure bool, env ...string) string {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^TestEnvProxyChild$", "-test.v")
	clean := []string{}
	for _, kv := range os.Environ() {
		k := strings.ToUpper(strings.SplitN(kv, "=", 2)[0])
		if k == "HTTP_PROXY" || k == "HTTPS_PROXY" || k == "NO_PROXY" || k == "ALL_PROXY" {
			continue
		}
		clean = append(clean, kv)
	}
	cmd.Env = append(clean, "PW_PROXY_CHILD_URL="+target)
	if insecure {
		cmd.Env = append(cmd.Env, "PW_PROXY_CHILD_INSECURE=1")
	}
	cmd.Env = append(cmd.Env, env...)
	out, _ := cmd.CombinedOutput()
	for _, l := range strings.Split(string(out), "\n") {
		if strings.HasPrefix(l, "RESULT ") {
			return strings.TrimPrefix(l, "RESULT ")
		}
	}
	t.Fatalf("child printed no result:\n%s", out)
	return ""
}

func TestEnvProxyIsHonoured(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "origin "+r.Host) }))
	defer origin.Close()
	tlsOrigin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "tls "+r.Host) }))
	defer tlsOrigin.Close()

	var mu sync.Mutex
	var seen []string
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, r.Method+" "+r.Host)
		mu.Unlock()
		if r.Method == http.MethodConnect {
			up, err := net.Dial("tcp", tlsOrigin.Listener.Addr().String())
			if err != nil {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			hj, _ := w.(http.Hijacker)
			c, buf, _ := hj.Hijack()
			c.Write([]byte("HTTP/1.1 200 Connection established\r\n\r\n"))
			go func() { io.Copy(up, buf); up.Close() }()
			io.Copy(c, up)
			c.Close()
			return
		}
		// Absolute-form request for a plain http:// target.
		io.WriteString(w, "via-proxy "+r.URL.String())
	}))
	defer proxy.Close()

	t.Run("HTTP_PROXY carries http:// sends (absolute-form)", func(t *testing.T) {
		got := runChild(t, "http://api.example.invalid:8080/x", false, "HTTP_PROXY="+proxy.URL)
		if got != "200 via-proxy http://api.example.invalid:8080/x" {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("HTTPS_PROXY tunnels https:// with CONNECT, TLS end to end", func(t *testing.T) {
		got := runChild(t, "https://secure.example.invalid/", true, "HTTPS_PROXY="+proxy.URL)
		if got != "200 tls secure.example.invalid" {
			t.Fatalf("got %q", got)
		}
		mu.Lock()
		defer mu.Unlock()
		if !contains(seen, "CONNECT secure.example.invalid:443") {
			t.Fatalf("proxy saw %v", seen)
		}
	})
	t.Run("NO_PROXY sends directly", func(t *testing.T) {
		got := runChild(t, "http://api.example.invalid/", false, "HTTP_PROXY="+proxy.URL, "NO_PROXY=api.example.invalid")
		if !strings.HasPrefix(got, "err=") {
			t.Fatalf("expected a direct (failing DNS) send, got %q", got)
		}
	})
	t.Run("loopback targets never use the proxy (Go rule)", func(t *testing.T) {
		got := runChild(t, origin.URL+"/", false, "HTTP_PROXY="+proxy.URL)
		if !strings.HasPrefix(got, "200 origin 127.0.0.1:") {
			t.Fatalf("got %q", got)
		}
	})
}

func contains(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}
