package load

import (
	"encoding/json"
	"math"
	"os"
	"strings"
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
			MaxVus, WarnVus, MinDurationSeconds, MaxDurationSeconds, MaxRps, MaxRequests int
		} `json:"caps"`
		Validate []struct {
			Vus             int     `json:"vus"`
			DurationSeconds float64 `json:"durationSeconds"`
			Rps             int     `json:"rps"`
			Error           *string `json:"error"`
		} `json:"validate"`
		Schedules []struct {
			Profile  goldenProfile `json:"profile"`
			StartVus int           `json:"startVus"`
			Stages   [][2]float64  `json:"stages"`
			Total    float64       `json:"totalSeconds"`
			MaxVus   int           `json:"maxVus"`
			At       [][2]float64  `json:"at"`
		} `json:"schedules"`
		ValidateProfile []struct {
			Profile goldenProfile `json:"profile"`
			Error   *string       `json:"error"`
		} `json:"validateProfile"`
		Threshold []struct {
			P95Ms       float64 `json:"p95Ms"`
			Requests    int     `json:"requests"`
			ThresholdMs float64 `json:"thresholdMs"`
			Pass        bool    `json:"pass"`
		} `json:"threshold"`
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
	if g.Caps.MaxVus != MaxVUs || g.Caps.WarnVus != WarnVUs || time.Duration(g.Caps.MaxDurationSeconds)*time.Second != MaxDuration || time.Duration(g.Caps.MinDurationSeconds)*time.Second != MinDuration || g.Caps.MaxRps != MaxRPS || g.Caps.MaxRequests != MaxRequests {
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
	for _, c := range g.Schedules {
		p := c.Profile.profile()
		s := ScheduleOf(p)
		near := func(a, b float64) bool { return math.Abs(a-b) < 1e-9 }
		if s.StartVUs != c.StartVus || s.MaxVUs != c.MaxVus || !near(s.TotalSeconds, c.Total) || len(s.Stages) != len(c.Stages) {
			t.Errorf("schedule %+v = %+v, want start %d max %d total %v stages %v", p, s, c.StartVus, c.MaxVus, c.Total, c.Stages)
			continue
		}
		for i, st := range c.Stages {
			if !near(s.Stages[i].Duration, st[0]) || float64(s.Stages[i].TargetVUs) != st[1] {
				t.Errorf("schedule %+v stage %d = %+v, want %v", p, i, s.Stages[i], st)
			}
		}
		for _, a := range c.At {
			if got := VUsAt(s, a[0]); float64(got) != a[1] {
				t.Errorf("VUsAt(%+v, %v) = %d, want %v", p, a[0], got, a[1])
			}
		}
	}
	for _, c := range g.ValidateProfile {
		got := ""
		if err := c.Profile.profile().Validate(); err != nil {
			got = err.Error()
		}
		want := ""
		if c.Error != nil {
			want = *c.Error
		}
		if got != want {
			t.Errorf("Validate(%+v) = %q, want %q", c.Profile, got, want)
		}
	}
	for _, c := range g.Threshold {
		th := c.ThresholdMs
		r := EvaluateThreshold(c.P95Ms, c.Requests, &th)
		if r == nil || r.Pass != c.Pass || r.P95Ms != c.P95Ms || r.P95ThresholdMs != th {
			t.Errorf("EvaluateThreshold(%+v) = %+v", c, r)
		}
	}
	if EvaluateThreshold(1, 1, nil) != nil || HighLoadWarning(100) != "" || !strings.Contains(HighLoadWarning(101), "High load: 101 virtual users (more than 100).") {
		t.Error("threshold none / high load warning")
	}
}

// goldenProfile is a profile as written in load.json (absent keys: unset).
type goldenProfile struct {
	Kind            string   `json:"kind"`
	Vus             int      `json:"vus"`
	DurationSeconds float64  `json:"durationSeconds"`
	RampUpSeconds   float64  `json:"rampUpSeconds"`
	RampDownSeconds float64  `json:"rampDownSeconds"`
	BaseVus         *int     `json:"baseVus"`
	Iterations      *int     `json:"iterations"`
	ThinkTimeMs     *float64 `json:"thinkTimeMs"`
	Rps             int      `json:"rps"`
	P95ThresholdMs  *float64 `json:"p95ThresholdMs"`
}

func secs(v float64) time.Duration { return time.Duration(math.Round(v * float64(time.Second))) }

func (g goldenProfile) profile() Profile {
	p := Profile{Kind: g.Kind, VUs: g.Vus, Duration: secs(g.DurationSeconds), RampUp: secs(g.RampUpSeconds), RampDown: secs(g.RampDownSeconds),
		BaseVUs: g.BaseVus, Iterations: g.Iterations, RPS: g.Rps, P95ThresholdMs: g.P95ThresholdMs}
	if g.ThinkTimeMs != nil {
		p.ThinkSet = true
		p.ThinkTime = time.Duration(*g.ThinkTimeMs * float64(time.Millisecond))
	}
	return p
}
