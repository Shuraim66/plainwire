package load

import (
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

// Same golden cases as test/load.test.ts: the extension's load panel uses
// the same caps, validation, loopback rule and percentiles as the CLI.
func TestLoadParity(t *testing.T) {
	data, err := os.ReadFile("../../../test/fixtures/parity/load.json")
	if err != nil {
		t.Fatal(err)
	}
	var g struct {
		Caps struct {
			MaxVus, MinDurationSeconds, MaxDurationSeconds, MaxRps, MaxRequests int
		} `json:"caps"`
		Validate []struct {
			Vus             int     `json:"vus"`
			DurationSeconds float64 `json:"durationSeconds"`
			Rps             int     `json:"rps"`
			Error           *string `json:"error"`
		} `json:"validate"`
		Loopback   [][2]any `json:"loopback"`
		Percentile []struct {
			Sorted []float64 `json:"sorted"`
			P      float64   `json:"p"`
			Want   float64   `json:"want"`
		} `json:"percentile"`
	}
	if err := json.Unmarshal(data, &g); err != nil {
		t.Fatal(err)
	}
	if g.Caps.MaxVus != MaxVUs || time.Duration(g.Caps.MaxDurationSeconds)*time.Second != MaxDuration || time.Duration(g.Caps.MinDurationSeconds)*time.Second != MinDuration || g.Caps.MaxRps != MaxRPS || g.Caps.MaxRequests != MaxRequests {
		t.Fatalf("caps differ from load.json: %+v", g.Caps)
	}
	for _, c := range g.Validate {
		err := Config{VUs: c.Vus, Duration: time.Duration(c.DurationSeconds * float64(time.Second)), RPS: c.Rps}.Validate()
		got := ""
		if err != nil {
			got = err.Error()
		}
		want := ""
		if c.Error != nil {
			want = *c.Error
		}
		if got != want {
			t.Errorf("Validate(%+v) = %q, want %q", c, got, want)
		}
	}
	for _, c := range g.Loopback {
		host := c[0].(string)
		if len(host) > 1 && host[0] == '[' {
			host = host[1 : len(host)-1]
		}
		if got := runner.IsLocal(host); got != c[1].(bool) {
			t.Errorf("IsLocal(%q) = %v, want %v", c[0], got, c[1])
		}
	}
	for _, c := range g.Percentile {
		if got := Percentile(c.Sorted, c.P); got != c.Want {
			t.Errorf("Percentile(%v, %v) = %v, want %v", c.Sorted, c.P, got, c.Want)
		}
	}
}
