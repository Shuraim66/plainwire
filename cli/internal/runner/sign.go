package runner

// Signing auth (AWS SigV4, HTTP Digest) and client certificates (mTLS),
// mirroring src/auth/sign.ts and src/auth/execute.ts.
//
// Libraries: github.com/aws/aws-sdk-go-v2/aws/signer/v4 (Apache-2.0),
// github.com/icholy/digest (MIT), software.sslmate.com/src/go-pkcs12
// (BSD-3-Clause), github.com/youmark/pkcs8 (MIT, encrypted PKCS#8 keys).

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/build"
	"github.com/Shuraim66/plainwire/cli/internal/model"
	"github.com/aws/aws-sdk-go-v2/aws"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/icholy/digest"
	"github.com/youmark/pkcs8"
	pkcs12 "software.sslmate.com/src/go-pkcs12"
)

// resolved signing inputs with {{vars}} substituted; missing collects names.
type signing struct {
	aws        *model.AwsV4
	digestUser string
	digestPass string
	isDigest   bool
	cert       *model.ClientCert
	missing    []string
}

func resolveSigning(req *model.Request, maps []model.VarMap, red *Redactor) *signing {
	s := &signing{}
	sub := func(v string) string {
		out, miss := model.Substitute(v, maps)
		s.missing = append(s.missing, miss...)
		return out
	}
	switch req.Auth.Type {
	case "awsv4":
		if a := req.Auth.AWS; a != nil {
			s.aws = &model.AwsV4{AccessKeyID: strings.TrimSpace(sub(a.AccessKeyID)), SecretAccessKey: sub(a.SecretAccessKey),
				SessionToken: sub(a.SessionToken), Region: strings.TrimSpace(sub(a.Region)), Service: strings.TrimSpace(sub(a.Service))}
			red.Add(s.aws.SecretAccessKey, s.aws.SessionToken)
		}
	case "digest":
		s.isDigest = true
		s.digestUser, s.digestPass = sub(req.Auth.Username), sub(req.Auth.Password)
		red.Add(s.digestPass)
	}
	if c := req.Settings.ClientCert; c != nil {
		s.cert = &model.ClientCert{Cert: strings.TrimSpace(sub(c.Cert)), Key: strings.TrimSpace(sub(c.Key)), Pfx: strings.TrimSpace(sub(c.Pfx)),
			Passphrase: sub(c.Passphrase), CA: strings.TrimSpace(sub(c.CA))}
		red.Add(s.cert.Passphrase)
	}
	return s
}

// loadClientCert reads the certificate files through readFile (same
// root/outside rules as uploads) and returns the TLS material.
func loadClientCert(c *model.ClientCert, readFile build.FileReader) ([]tls.Certificate, *x509.CertPool, error) {
	if p := c.Problem(); p != "" {
		return nil, nil, fmt.Errorf("client certificate settings: %s", p)
	}
	if readFile == nil {
		return nil, nil, errors.New("client certificate: files cannot be read here")
	}
	read := func(p string) ([]byte, error) {
		d, err := readFile(p)
		if err != nil {
			return nil, fmt.Errorf("client certificate: %s", strings.TrimPrefix(err.Error(), "file upload: "))
		}
		return d.Data, nil
	}
	var certs []tls.Certificate
	switch {
	case c.Pfx != "":
		data, err := read(c.Pfx)
		if err != nil {
			return nil, nil, err
		}
		key, leaf, chain, err := pkcs12.DecodeChain(data, c.Passphrase)
		if err != nil {
			return nil, nil, fmt.Errorf("client certificate: cannot read PFX (wrong passphrase?): %v", err)
		}
		tc := tls.Certificate{Certificate: [][]byte{leaf.Raw}, PrivateKey: key, Leaf: leaf}
		for _, ca := range chain {
			tc.Certificate = append(tc.Certificate, ca.Raw)
		}
		certs = append(certs, tc)
	case c.Cert != "":
		certPEM, err := read(c.Cert)
		if err != nil {
			return nil, nil, err
		}
		keyPEM, err := read(c.Key)
		if err != nil {
			return nil, nil, err
		}
		if c.Passphrase != "" {
			if keyPEM, err = decryptKeyPEM(keyPEM, c.Passphrase); err != nil {
				return nil, nil, err
			}
		}
		tc, err := tls.X509KeyPair(certPEM, keyPEM)
		if err != nil {
			return nil, nil, fmt.Errorf("client certificate: %v", err)
		}
		certs = append(certs, tc)
	}
	var roots *x509.CertPool
	if c.CA != "" {
		data, err := read(c.CA)
		if err != nil {
			return nil, nil, err
		}
		if roots, err = x509.SystemCertPool(); err != nil || roots == nil {
			roots = x509.NewCertPool()
		}
		if !roots.AppendCertsFromPEM(data) {
			return nil, nil, errors.New("client certificate: extra CA file has no PEM certificate")
		}
	}
	return certs, roots, nil
}

// decryptKeyPEM turns an "ENCRYPTED PRIVATE KEY" (PKCS#8) into a plain one.
func decryptKeyPEM(data []byte, pass string) ([]byte, error) {
	block, _ := pem.Decode(data)
	if block == nil {
		return nil, errors.New("client certificate: key file is not PEM")
	}
	if block.Type != "ENCRYPTED PRIVATE KEY" {
		return data, nil // not encrypted (or legacy format tls.X509KeyPair reports)
	}
	key, err := pkcs8.ParsePKCS8PrivateKey(block.Bytes, []byte(pass))
	if err != nil {
		return nil, errors.New("client certificate: cannot decrypt the private key (wrong passphrase?)")
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, fmt.Errorf("client certificate: %v", err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), nil
}

// signAWS signs b in place with SigV4 over its final method, URL, headers
// and body bytes. S3 also gets X-Amz-Content-Sha256 (as the aws4 library does).
func signAWS(ctx context.Context, b *build.Built, a *model.AwsV4, now time.Time) error {
	if a.AccessKeyID == "" || a.SecretAccessKey == "" || a.Region == "" || a.Service == "" {
		return errors.New("AWS Signature v4 needs an access key ID, secret access key, region and service")
	}
	u, err := url.Parse(b.URL)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, b.Method, u.String(), bytes.NewReader(b.Body))
	if err != nil {
		return err
	}
	for _, h := range b.Headers {
		switch strings.ToLower(h.Name) {
		case "authorization", "x-amz-date", "x-amz-security-token", "x-amz-content-sha256", "host":
			continue
		}
		req.Header.Add(h.Name, h.Value)
	}
	sum := sha256.Sum256(b.Body)
	hash := hex.EncodeToString(sum[:])
	if a.Service == "s3" {
		req.Header.Set("X-Amz-Content-Sha256", hash)
	}
	creds := aws.Credentials{AccessKeyID: a.AccessKeyID, SecretAccessKey: a.SecretAccessKey, SessionToken: a.SessionToken}
	if err := v4.NewSigner().SignHTTP(ctx, creds, req, hash, a.Service, a.Region, now.UTC()); err != nil {
		return err
	}
	b.Headers = b.Headers[:0:0]
	for name, vals := range req.Header {
		for _, v := range vals {
			b.Headers = append(b.Headers, build.Header{Name: name, Value: v})
		}
	}
	return nil
}

// digestRetry returns the Authorization value for a 401 with a usable Digest
// challenge (strongest of SHA-256, MD5; qop=auth or none), or "".
func digestRetry(h http.Header, method, rawURL, user, pass string) (string, error) {
	var best *digest.Challenge
	rank := func(c *digest.Challenge) int {
		switch strings.ToUpper(c.Algorithm) {
		case "SHA-256":
			return 0
		case "SHA-256-SESS":
			return 1
		case "MD5", "":
			return 2
		}
		return 3
	}
	for _, v := range h.Values("WWW-Authenticate") {
		if !digest.IsDigest(v) {
			continue
		}
		c, err := digest.ParseChallenge(v)
		if err != nil || !digest.CanDigest(c) || (len(c.QOP) > 0 && !c.SupportsQOP("auth")) {
			continue
		}
		if best == nil || rank(c) < rank(best) {
			best = c
		}
	}
	if best == nil {
		return "", nil
	}
	if len(best.QOP) > 0 {
		best.QOP = []string{"auth"}
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return "", err
	}
	creds, err := digest.Digest(best, digest.Options{Method: method, URI: u.RequestURI(), Count: 1, Username: user, Password: pass})
	if err != nil {
		return "", err
	}
	return creds.String(), nil
}
