package runner

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/model"
)

const codeReq = `{"kind":"request","version":1,"name":"me","method":"GET","url":"%s/api","params":[],"headers":[],"body":{"type":"none"},
 "auth":{"type":"oauth2","grant":"authorization_code","authUrl":"https://login.test/authorize","tokenUrl":"%s/token","clientId":"c","clientSecret":"","redirectUri":"http://127.0.0.1:8765/callback","pkce":false,"clientAuth":"basic"}}`

func TestAuthCodeParsedButNeverSent(t *testing.T) {
	var seen []string
	srv := chainServer(t, &seen)
	r := parse(t, strings.ReplaceAll(codeReq, "%s", srv.URL))
	a := r.Auth.OAuth2
	if a.Grant != "authorization_code" || a.AuthURL != "https://login.test/authorize" || a.RedirectURI != "http://127.0.0.1:8765/callback" || !a.NoPKCE {
		t.Fatalf("parsed %+v", a)
	}
	s := Run(context.Background(), []discover.Item{item("me", r)}, Options{Timeout: 5 * time.Second})
	if s.Failed != 1 || len(seen) != 0 || s.Results[0].Sent || !strings.Contains(s.Results[0].Reason, "CLI cannot do (not sent)") {
		t.Fatalf("%+v seen=%v", s.Results[0], seen)
	}
}

func TestAuthCodeValidationMessages(t *testing.T) {
	for in, want := range map[string]string{
		`"redirectUri":"https://evil.test/cb"`: `"auth.redirectUri" must be a loopback URL like http://127.0.0.1:8765/callback`,
		`"redirectUri":"http://127.0.0.1/cb"`:  `"auth.redirectUri" must be a loopback URL like http://127.0.0.1:8765/callback`,
		`"pkce":"yes"`:                         `"auth.pkce" must be true or false`,
	} {
		js := `{"kind":"request","version":1,"name":"x","method":"GET","url":"u","auth":{"type":"oauth2","grant":"authorization_code","tokenUrl":"t","clientId":"c",` + in + `}}`
		if _, err := model.ParseRequest([]byte(js)); err == nil || err.Error() != want {
			t.Errorf("%s: got %v want %q", in, err, want)
		}
	}
	if _, err := model.ParseRequest([]byte(`{"kind":"request","version":1,"name":"x","method":"GET","url":"u","auth":{"type":"oauth2","grant":"password"}}`)); err == nil || err.Error() != `unsupported oauth2 grant "password"` {
		t.Errorf("grant: %v", err)
	}
}

func TestGrpcSkippedNeverContacted(t *testing.T) {
	var seen []string
	srv := chainServer(t, &seen)
	r := parse(t, `{"kind":"request","version":1,"protocol":"grpc","name":"g","url":"grpc://`+strings.TrimPrefix(srv.URL, "http://")+`","grpc":{"service":"demo.Greeter","method":"SayHello"},"body":{"type":"json","content":"{}"}}`)
	s := Run(context.Background(), []discover.Item{item("g", r)}, Options{Timeout: 5 * time.Second})
	if s.Skipped != 1 || s.Failed != 0 || len(seen) != 0 || s.Results[0].Method != "GRPC" || !strings.Contains(s.Results[0].Reason, "SKIPPED: gRPC requests are not run by the CLI yet") {
		t.Fatalf("%+v seen=%v", s.Results[0], seen)
	}
}

func TestSocketIOSkippedNeverContacted(t *testing.T) {
	var seen []string
	srv := chainServer(t, &seen)
	r := parse(t, `{"kind":"request","version":1,"protocol":"socketio","name":"s","url":"`+srv.URL+`/chat","socketio":{"event":"chat"},"body":{"type":"text","content":"hi"}}`)
	s := Run(context.Background(), []discover.Item{item("s", r)}, Options{Timeout: 5 * time.Second})
	if s.Skipped != 1 || s.Failed != 0 || len(seen) != 0 || s.Results[0].Method != "SIO" || !strings.Contains(s.Results[0].Reason, "SKIPPED: Socket.IO requests are not run by the CLI yet") {
		t.Fatalf("%+v seen=%v", s.Results[0], seen)
	}
}
