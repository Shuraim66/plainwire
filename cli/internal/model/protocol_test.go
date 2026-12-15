package model

import (
	"strings"
	"testing"
)

func TestParseProtocol(t *testing.T) {
	ok := map[string]string{
		`{"kind":"request"}`:                   "",
		`{"kind":"request","protocol":"http"}`: "",
		`{"kind":"request","protocol":"websocket","method":"POST","url":"ws://x","websocket":{"subprotocols":["chat.v1","mqtt"]},"body":{"type":"json","content":"{}"}}`: "websocket",
		`{"kind":"request","protocol":"sse","url":"http://x"}`: "sse",
	}
	for in, want := range ok {
		r, err := ParseRequest([]byte(in))
		if err != nil {
			t.Fatalf("%s: %v", in, err)
		}
		if r.Protocol != want || r.Method != "GET" && want != "" {
			t.Errorf("%s: protocol %q method %q", in, r.Protocol, r.Method)
		}
	}
	bad := map[string]string{
		`{"kind":"request","protocol":"mqtt"}`:                                             "unknown protocol",
		`{"kind":"request","protocol":"sse","method":"POST"}`:                              "GET",
		`{"kind":"request","protocol":"sse","body":{"type":"json","content":"{}"}}`:        "body",
		`{"kind":"request","protocol":"websocket","body":{"type":"form-data","form":[]}}`:  "none, text or json",
		`{"kind":"request","protocol":"websocket","websocket":{"subprotocols":["a b"]}}`:   "subprotocols",
		`{"kind":"request","protocol":"websocket","websocket":{"subprotocols":["a","a"]}}`: "duplicates",
		`{"kind":"request","websocket":{}}`:                                                "only allowed",
	}
	for in, want := range bad {
		if _, err := ParseRequest([]byte(in)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: got %v, want error containing %q", in, err, want)
		}
	}
}
