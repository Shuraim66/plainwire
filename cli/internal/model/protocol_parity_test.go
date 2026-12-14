package model

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// Same golden cases as test/parity.test.ts.
func TestProtocolParity(t *testing.T) {
	data, err := os.ReadFile("../../../test/fixtures/parity/protocol.json")
	if err != nil {
		t.Fatal(err)
	}
	var p struct {
		Valid []struct {
			File     json.RawMessage `json:"file"`
			Protocol string          `json:"protocol"`
		} `json:"valid"`
		Invalid []struct {
			File  json.RawMessage `json:"file"`
			Error string          `json:"error"`
		} `json:"invalid"`
	}
	if err := json.Unmarshal(data, &p); err != nil {
		t.Fatal(err)
	}
	for i, c := range p.Valid {
		r, err := ParseRequest(c.File)
		if err != nil {
			t.Fatalf("valid %d: %v", i, err)
		}
		got := r.Protocol
		if got == "" {
			got = "http"
		}
		if got != c.Protocol || (got != "http" && r.Method != "GET") {
			t.Errorf("valid %d: %q %q", i, got, r.Method)
		}
	}
	for i, c := range p.Invalid {
		if _, err := ParseRequest(c.File); err == nil || !strings.Contains(err.Error(), c.Error) {
			t.Errorf("invalid %d: got %v, want %q", i, err, c.Error)
		}
	}
}
