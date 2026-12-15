package runner

import (
	"context"
	"crypto/md5"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/build"
	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/model"
	"github.com/youmark/pkcs8"
	pkcs12 "software.sslmate.com/src/go-pkcs12"
)

func TestSigV4GetVanillaVector(t *testing.T) {
	b := &build.Built{Method: "GET", URL: "https://example.amazonaws.com/"}
	err := signAWS(context.Background(), b, &model.AwsV4{AccessKeyID: "AKIDEXAMPLE", SecretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", Region: "us-east-1", Service: "service"},
		time.Date(2015, 8, 30, 12, 36, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	var auth string
	for _, h := range b.Headers {
		if strings.EqualFold(h.Name, "authorization") {
			auth = h.Value
		}
	}
	want := "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31"
	if auth != want {
		t.Fatalf("got %q", auth)
	}
}

func parseReq(t *testing.T, v map[string]any) *model.Request {
	t.Helper()
	data, _ := json.Marshal(v)
	r, err := model.ParseRequest(data)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func TestSigV4EndToEndS3Body(t *testing.T) {
	var got *http.Request
	var body []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, body = r, must(io.ReadAll(r.Body))
		fmt.Fprint(w, "echo AWS_SECRET_xyz")
	}))
	defer srv.Close()
	r := parseReq(t, map[string]any{"kind": "request", "version": 1, "name": "s3", "method": "PUT", "url": srv.URL + "/b/k?x=1",
		"body": map[string]any{"type": "text", "content": "hello"},
		"auth": map[string]any{"type": "awsv4", "accessKeyId": "{{AK}}", "secretAccessKey": "{{SK}}", "sessionToken": "{{ST}}", "region": "eu-west-1", "service": "s3"}})
	red := NewRedactor()
	s := Run(context.Background(), []discover.Item{item("s3", r)}, Options{Timeout: 5 * time.Second, Redactor: red,
		Maps: []model.VarMap{{"AK": "AKIDTEST", "SK": "AWS_SECRET_xyz", "ST": "SESSION_tok_1"}}})
	res := s.Results[0]
	if !res.Sent || res.Status != 200 {
		t.Fatalf("%+v", res)
	}
	if !regexp.MustCompile(`^AWS4-HMAC-SHA256 Credential=AKIDTEST/\d{8}/eu-west-1/s3/aws4_request, SignedHeaders=.*host;x-amz-content-sha256;x-amz-date;x-amz-security-token`).MatchString(got.Header.Get("Authorization")) {
		t.Fatalf("auth %q", got.Header.Get("Authorization"))
	}
	sum := sha256.Sum256(body)
	if got.Header.Get("X-Amz-Content-Sha256") != hex.EncodeToString(sum[:]) || got.Header.Get("X-Amz-Security-Token") != "SESSION_tok_1" {
		t.Fatal("payload hash or session token wrong")
	}
	if out, _ := json.Marshal(s); strings.Contains(string(out), "AWS_SECRET_xyz") || strings.Contains(string(out), "SESSION_tok_1") {
		t.Fatalf("secret leaked: %s", out)
	}
}

func TestSigV4MissingFieldsNotSent(t *testing.T) {
	r := parseReq(t, map[string]any{"kind": "request", "version": 1, "name": "a", "method": "GET", "url": "https://h.test/",
		"auth": map[string]any{"type": "awsv4", "accessKeyId": "A", "secretAccessKey": "S", "region": "", "service": "x"}})
	res := Run(context.Background(), []discover.Item{item("a", r)}, Options{Timeout: time.Second}).Results[0]
	if res.Sent || !strings.Contains(res.Reason, "region") {
		t.Fatalf("%+v", res)
	}
}

func TestDigestEndToEnd(t *testing.T) {
	h := func(s string) string { x := md5.Sum([]byte(s)); return hex.EncodeToString(x[:]) }
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		a := r.Header.Get("Authorization")
		if a == "" {
			w.Header().Add("WWW-Authenticate", `Digest realm="t", qop="auth", nonce="abc123", opaque="op"`)
			w.WriteHeader(401)
			return
		}
		p := map[string]string{}
		for _, m := range regexp.MustCompile(`(\w+)=(?:"([^"]*)"|([^,\s]*))`).FindAllStringSubmatch(a, -1) {
			p[m[1]] = m[2] + m[3]
		}
		ha1, ha2 := h("u:t:pw-SECRET-9"), h(r.Method+":"+p["uri"])
		if p["uri"] == "/p?q=1" && p["response"] == h(ha1+":abc123:"+p["nc"]+":"+p["cnonce"]+":auth:"+ha2) && p["opaque"] == "op" {
			fmt.Fprint(w, "welcome pw-SECRET-9")
			return
		}
		w.WriteHeader(403)
	}))
	defer srv.Close()
	r := parseReq(t, map[string]any{"kind": "request", "version": 1, "name": "d", "method": "GET", "url": srv.URL + "/p?q=1",
		"auth": map[string]any{"type": "digest", "username": "u", "password": "{{PW}}"}})
	s := Run(context.Background(), []discover.Item{item("d", r)}, Options{Timeout: 5 * time.Second, Maps: []model.VarMap{{"PW": "pw-SECRET-9"}}})
	if s.Results[0].Status != 200 || calls != 2 {
		t.Fatalf("status %d calls %d", s.Results[0].Status, calls)
	}
	if out, _ := json.Marshal(s); strings.Contains(string(out), "pw-SECRET-9") {
		t.Fatal("password leaked")
	}
}

func TestDigestPicksStrongestAndSkipsUnsupported(t *testing.T) {
	hd := http.Header{}
	hd.Add("WWW-Authenticate", `Digest realm="r", qop="auth", algorithm=MD5, nonce="n1"`)
	hd.Add("WWW-Authenticate", `Digest realm="r", qop="auth", algorithm=SHA-256, nonce="n2"`)
	v, err := digestRetry(hd, "GET", "http://h/x", "u", "p")
	if err != nil || !strings.Contains(v, `nonce="n2"`) || !strings.Contains(v, "SHA-256") {
		t.Fatalf("%q %v", v, err)
	}
	only := http.Header{"Www-Authenticate": {`Digest realm="r", qop="auth-int", nonce="n"`}}
	if v, _ := digestRetry(only, "GET", "http://h/x", "u", "p"); v != "" {
		t.Fatalf("auth-int only should be skipped: %q", v)
	}
}

// --- mTLS ---------------------------------------------------------------

type pki struct {
	dir           string
	caPEM         []byte
	serverTLS     tls.Certificate
	clientCertPEM []byte
	clientKeyPEM  []byte
	clientKey     *rsa.PrivateKey
	clientCert    *x509.Certificate
	caCert        *x509.Certificate
}

func newPKI(t *testing.T) *pki {
	t.Helper()
	mk := func(tmpl, parent *x509.Certificate, pub *rsa.PublicKey, signer *rsa.PrivateKey) *x509.Certificate {
		der, err := x509.CreateCertificate(rand.Reader, tmpl, parent, pub, signer)
		if err != nil {
			t.Fatal(err)
		}
		c, _ := x509.ParseCertificate(der)
		return c
	}
	key := func() *rsa.PrivateKey { k, _ := rsa.GenerateKey(rand.Reader, 2048); return k }
	now := time.Now()
	caKey := key()
	caT := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Test CA"}, NotBefore: now.Add(-time.Hour), NotAfter: now.Add(time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	ca := mk(caT, caT, &caKey.PublicKey, caKey)
	sKey := key()
	sc := mk(&x509.Certificate{SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: "127.0.0.1"}, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, NotBefore: now.Add(-time.Hour), NotAfter: now.Add(time.Hour), ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}, ca, &sKey.PublicKey, caKey)
	cKey := key()
	cc := mk(&x509.Certificate{SerialNumber: big.NewInt(3), Subject: pkix.Name{CommonName: "plainwire-client"}, NotBefore: now.Add(-time.Hour), NotAfter: now.Add(time.Hour), ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}}, ca, &cKey.PublicKey, caKey)
	p := &pki{dir: t.TempDir(), caCert: ca, clientKey: cKey, clientCert: cc}
	p.caPEM = pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: ca.Raw})
	p.serverTLS = tls.Certificate{Certificate: [][]byte{sc.Raw}, PrivateKey: sKey}
	p.clientCertPEM = pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cc.Raw})
	der, _ := x509.MarshalPKCS8PrivateKey(cKey)
	p.clientKeyPEM = pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
	ws := filepath.Join(p.dir, "ws", "certs")
	_ = os.MkdirAll(ws, 0o755)
	write := func(name string, data []byte) { _ = os.WriteFile(filepath.Join(ws, name), data, 0o600) }
	write("ca.crt", p.caPEM)
	write("client.crt", p.clientCertPEM)
	write("client.key", p.clientKeyPEM)
	enc, err := pkcs8.MarshalPrivateKey(cKey, []byte("key-PASS-3"), nil)
	if err != nil {
		t.Fatal(err)
	}
	write("client-enc.key", pem.EncodeToMemory(&pem.Block{Type: "ENCRYPTED PRIVATE KEY", Bytes: enc}))
	pfx, err := pkcs12.Modern.Encode(cKey, cc, []*x509.Certificate{ca}, "p12-PASS-7")
	if err != nil {
		t.Fatal(err)
	}
	write("client.p12", pfx)
	_ = os.WriteFile(filepath.Join(p.dir, "outside-ca.crt"), p.caPEM, 0o600)
	return p
}

func TestClientCertMTLS(t *testing.T) {
	p := newPKI(t)
	pool := x509.NewCertPool()
	pool.AddCert(p.caCert)
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "hello %s", r.TLS.PeerCertificates[0].Subject.CommonName)
	}))
	srv.TLS = &tls.Config{Certificates: []tls.Certificate{p.serverTLS}, ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: pool}
	srv.StartTLS()
	defer srv.Close()
	root := filepath.Join(p.dir, "ws")
	run := func(cc map[string]any, vars model.VarMap, allowOutside bool) Result {
		r := parseReq(t, map[string]any{"kind": "request", "version": 1, "name": "m", "method": "GET", "url": srv.URL,
			"settings": map[string]any{"clientCert": cc}, "assertions": []any{}})
		r.Assertions = []model.Assertion{{Source: "body", Op: "contains", Value: "hello plainwire-client", HasValue: true}}
		return Run(context.Background(), []discover.Item{item("m", r)}, Options{Timeout: 5 * time.Second, Maps: []model.VarMap{vars},
			ReadFile: build.NewFileReader(root, allowOutside)}).Results[0]
	}
	ok := func(name string, res Result) {
		t.Helper()
		if !res.Sent || res.Status != 200 || !res.Passed {
			t.Fatalf("%s: %+v", name, res)
		}
	}
	ok("pem", run(map[string]any{"cert": "certs/client.crt", "key": "certs/client.key", "ca": "certs/ca.crt"}, nil, false))
	ok("pfx", run(map[string]any{"pfx": "certs/client.p12", "passphrase": "{{P12}}", "ca": "certs/ca.crt"}, model.VarMap{"P12": "p12-PASS-7"}, false))
	ok("encrypted key", run(map[string]any{"cert": "certs/client.crt", "key": "certs/client-enc.key", "passphrase": "key-PASS-3", "ca": "certs/ca.crt"}, nil, false))

	bad := run(map[string]any{"pfx": "certs/client.p12", "passphrase": "wrong-PASS", "ca": "certs/ca.crt"}, nil, false)
	if bad.Sent || strings.Contains(bad.Reason, "wrong-PASS") {
		t.Fatalf("bad passphrase: %+v", bad)
	}
	if r := run(map[string]any{"ca": "certs/ca.crt"}, nil, false); r.Status == 200 {
		t.Fatal("server must refuse without a client cert")
	}
	if r := run(map[string]any{"cert": "certs/client.crt", "key": "certs/client.key"}, nil, false); r.Sent && r.Status == 200 {
		t.Fatal("verification must stay on without the extra CA")
	}
	out := run(map[string]any{"cert": "certs/client.crt", "key": "certs/client.key", "ca": "../outside-ca.crt"}, nil, false)
	if out.Sent || !strings.Contains(out.Reason, "outside") {
		t.Fatalf("outside: %+v", out)
	}
	ok("outside allowed", run(map[string]any{"cert": "certs/client.crt", "key": "certs/client.key", "ca": "../outside-ca.crt"}, nil, true))
	half := run(map[string]any{"cert": "certs/client.crt"}, nil, false)
	if half.Sent || !strings.Contains(half.Reason, "cert and key must both be set") {
		t.Fatalf("half: %+v", half)
	}
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}
