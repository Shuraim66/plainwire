package load

import (
	"fmt"
	"math"
	"time"
)

// Load profiles (pure): Fixed, Ramp up, Spike and Peak as VU stages, the
// validation of a full load configuration and the p95 threshold gate. Mirrors
// src/load/profile.ts; both sides are checked by test/fixtures/parity/load.json.

// Profile kinds.
const (
	KindFixed = "fixed"
	KindRamp  = "ramp"
	KindSpike = "spike"
	KindPeak  = "peak"
)

// Limits not covered by the caps.
const (
	MaxThinkTime    = time.Minute
	MaxThresholdMs  = 600_000
	maxThresholdMsF = float64(MaxThresholdMs)
)

// Profile is a full load configuration.
type Profile struct {
	Kind string
	// VUs is the target (fixed, ramp) or peak (spike, peak) VU count.
	VUs int
	// Duration is the total (fixed, spike, peak) or the hold at VUs (ramp).
	Duration         time.Duration
	RampUp, RampDown time.Duration // ramp only
	BaseVUs          *int          // spike, peak (default: vus/10, at least 1)
	Iterations       *int          // fixed only: total iterations across all VUs; Duration is then the time limit
	ThinkTime        time.Duration // pause after each iteration, per VU
	ThinkSet         bool          // ThinkTime was given (validated even when 0)
	RPS              int           // total request-rate cap (0: none)
	P95ThresholdMs   *float64      // fail the run when p95 is above this
}

// Stage moves the target VU count linearly to TargetVUs over Duration seconds.
type Stage struct {
	Duration  float64
	TargetVUs int
}

// Schedule is the VU curve of a profile.
type Schedule struct {
	StartVUs     int
	Stages       []Stage
	TotalSeconds float64
	MaxVUs       int
}

// ThresholdResult is the p95 gate outcome.
type ThresholdResult struct {
	P95ThresholdMs float64 `json:"p95ThresholdMs"`
	P95Ms          float64 `json:"p95Ms"`
	Pass           bool    `json:"pass"`
}

// DefaultBaseVUs is the spike/peak baseline when none is given.
func DefaultBaseVUs(vus int) int {
	return int(math.Max(1, math.Round(float64(vus)/10)))
}

// Schedule returns the VU stages of the profile.
func (p Profile) Schedule() Schedule { return ScheduleOf(p) }

// ScheduleOf returns the VU stages of a profile.
func ScheduleOf(p Profile) Schedule {
	v := p.VUs
	T := p.Duration.Seconds()
	b := DefaultBaseVUs(v)
	if p.BaseVUs != nil {
		b = *p.BaseVUs
	}
	if b > v {
		b = v
	}
	start := v
	var st []Stage
	switch p.Kind {
	case KindRamp:
		start = 0
		st = []Stage{{p.RampUp.Seconds(), v}, {T, v}, {p.RampDown.Seconds(), 0}}
	case KindSpike:
		start = b
		st = []Stage{{T * 0.2, b}, {T * 0.05, v}, {T * 0.2, v}, {T * 0.05, b}, {T * 0.5, b}}
	case KindPeak:
		start = b
		st = []Stage{{T * 0.3, v}, {T * 0.4, v}, {T * 0.3, b}}
	default:
		st = []Stage{{T, v}}
	}
	s := Schedule{StartVUs: start, MaxVUs: start}
	for _, x := range st {
		if x.Duration > 0 {
			s.Stages = append(s.Stages, x)
			s.TotalSeconds += x.Duration
			if x.TargetVUs > s.MaxVUs {
				s.MaxVUs = x.TargetVUs
			}
		}
	}
	return s
}

// VUsAt is the target VU count t seconds after the start (nearest whole VU).
func VUsAt(s Schedule, t float64) int {
	from := s.StartVUs
	at := 0.0
	for _, st := range s.Stages {
		if t < at+st.Duration {
			return int(math.Round(float64(from) + float64(st.TargetVUs-from)*((t-at)/st.Duration)))
		}
		at += st.Duration
		from = st.TargetVUs
	}
	return from
}

// Validate checks the profile with the same rules, messages and order as
// validateProfile in src/load/profile.ts.
func (p Profile) Validate() error {
	switch p.Kind {
	case KindFixed, KindRamp, KindSpike, KindPeak:
	default:
		return fmt.Errorf("--profile must be fixed, ramp, spike or peak")
	}
	if p.VUs < 1 || p.VUs > MaxVUs {
		return fmt.Errorf("--vus must be 1 to %d", MaxVUs)
	}
	if p.Kind == KindRamp {
		total := p.RampUp + p.Duration + p.RampDown
		if p.RampUp < 0 || p.Duration < 0 || p.RampDown < 0 || total < MinDuration || total > MaxDuration {
			return fmt.Errorf("--ramp-up, --duration (hold) and --ramp-down must each be 0 or more and total %s to %s", MinDuration, MaxDuration)
		}
	} else if p.Duration < MinDuration || p.Duration > MaxDuration {
		return fmt.Errorf("--duration must be %s to %s", MinDuration, MaxDuration)
	}
	if p.Kind != KindRamp && (p.RampUp != 0 || p.RampDown != 0) {
		return fmt.Errorf("--ramp-up and --ramp-down only work with the ramp profile")
	}
	if p.BaseVUs != nil {
		if p.Kind != KindSpike && p.Kind != KindPeak {
			return fmt.Errorf("--base-vus only works with the spike and peak profiles")
		}
		if *p.BaseVUs < 0 || *p.BaseVUs > p.VUs {
			return fmt.Errorf("--base-vus must be 0 to --vus")
		}
	}
	if p.Iterations != nil {
		if p.Kind != KindFixed {
			return fmt.Errorf("--iterations only works with the fixed profile")
		}
		if *p.Iterations < 1 || *p.Iterations > MaxRequests {
			return fmt.Errorf("--iterations must be 1 to %d", MaxRequests)
		}
	}
	if p.ThinkSet && (p.ThinkTime < 0 || p.ThinkTime > MaxThinkTime) {
		return fmt.Errorf("--think-time must be 0 to %s", MaxThinkTime)
	}
	if p.RPS < 0 || p.RPS > MaxRPS {
		return fmt.Errorf("--rps must be 0 (no limit) to %d", MaxRPS)
	}
	if p.P95ThresholdMs != nil && !(*p.P95ThresholdMs > 0 && *p.P95ThresholdMs <= maxThresholdMsF) {
		return fmt.Errorf("--threshold-p95 must be more than 0 and at most %d ms", MaxThresholdMs)
	}
	return nil
}

// HighLoadWarning is the text to show above WarnVUs virtual users, else "".
func HighLoadWarning(vus int) string {
	if vus <= WarnVUs {
		return ""
	}
	return fmt.Sprintf("High load: %d virtual users (more than %d). Only run this against hosts you own or are allowed to test; it can overload a small server.", vus, WarnVUs)
}

// EvaluateThreshold is the p95 gate: nil without a threshold, else it passes
// when there were requests and p95 <= threshold.
func EvaluateThreshold(p95Ms float64, requests int, thresholdMs *float64) *ThresholdResult {
	if thresholdMs == nil {
		return nil
	}
	return &ThresholdResult{P95ThresholdMs: *thresholdMs, P95Ms: p95Ms, Pass: requests > 0 && p95Ms <= *thresholdMs}
}
