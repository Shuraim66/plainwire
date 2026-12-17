// Package load runs a short load test: virtual users (VUs) loop over the
// request files for a fixed duration, optionally paced to a target request
// rate, and the run is summarised as throughput, error rate and latency
// percentiles. Hard caps keep it a developer tool, not a stress weapon; the
// CLI only runs it against hosts the user pinned or confirmed (docs/LOAD.md).
package load

import (
	"context"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/model"
	"github.com/Shuraim66/plainwire/cli/internal/runner"
	"golang.org/x/time/rate"
)

// Hard caps (not configurable above these).
const (
	MaxVUs         = 1000
	WarnVUs        = 100
	MaxDuration    = 10 * time.Minute
	MinDuration    = time.Second
	MaxRPS         = 1000
	MaxRequests    = 1_000_000
	DefaultVUs     = 1
	DefaultSeconds = 10
)

// Config of a load test.
type Config struct {
	VUs      int
	Duration time.Duration
	// RPS caps the total request rate across all VUs (0: as fast as the VUs go).
	RPS int
	// Profile, if set, replaces VUs, Duration and RPS (a fixed profile is built from them otherwise).
	Profile *Profile
	// Progress, if set, is called about every interval with live counters.
	Progress         func(elapsed time.Duration, requests, errors int64)
	ProgressInterval time.Duration
}

// Validate checks the caps.
func (c Config) Validate() error {
	switch {
	case c.VUs < 1 || c.VUs > MaxVUs:
		return fmt.Errorf("--vus must be 1 to %d", MaxVUs)
	case c.Duration < MinDuration || c.Duration > MaxDuration:
		return fmt.Errorf("--duration must be 1s to %s", MaxDuration)
	case c.RPS < 0 || c.RPS > MaxRPS:
		return fmt.Errorf("--rps must be 0 (no limit) to %d", MaxRPS)
	}
	return nil
}

// Report summarises a load test. Latencies are in milliseconds.
type Report struct {
	Profile         string  `json:"profile"`
	MaxVUs          int     `json:"maxVus"`
	Iterations      int     `json:"iterations"`
	VUs             int     `json:"vus"`
	DurationSeconds float64 `json:"durationSeconds"`
	TargetRPS       int     `json:"targetRps,omitempty"`
	Requests        int     `json:"requests"`
	// Errors are HTTP / network errors: not sent, or an unexpected status.
	Errors    int     `json:"errors"`
	ErrorRate float64 `json:"errorRate"`
	// FailedChecks: the status was as expected but an assertion (or capture) failed.
	FailedChecks     int              `json:"failedChecks"`
	FailedCheckRate  float64          `json:"failedCheckRate"`
	RPS              float64          `json:"rps"`
	LatencyMs        Latency          `json:"latencyMs"`
	Status           map[string]int   `json:"status"`
	TopErrors        []ErrorCount     `json:"topErrors,omitempty"`
	Skipped          int              `json:"skipped,omitempty"`
	StoppedAtRequest bool             `json:"stoppedAtRequestCap,omitempty"`
	PerRequest       []RequestStats   `json:"perRequest"`
	Threshold        *ThresholdResult `json:"threshold,omitempty"`
}

// RequestStats are the numbers of one request (item) of the collection.
type RequestStats struct {
	Name            string  `json:"name"`
	Requests        int     `json:"requests"`
	Errors          int     `json:"errors"`
	ErrorRate       float64 `json:"errorRate"`
	FailedChecks    int     `json:"failedChecks"`
	FailedCheckRate float64 `json:"failedCheckRate"`
	RPS             float64 `json:"rps"`
	LatencyMs       Latency `json:"latencyMs"`
}

// Latency percentiles over every completed request (sent or not).
type Latency struct {
	Min  float64 `json:"min"`
	Mean float64 `json:"mean"`
	P50  float64 `json:"p50"`
	P90  float64 `json:"p90"`
	P95  float64 `json:"p95"`
	P99  float64 `json:"p99"`
	Max  float64 `json:"max"`
}

// ErrorCount is one failure reason (already masked) and how often it happened.
type ErrorCount struct {
	Reason string `json:"reason"`
	Count  int    `json:"count"`
}

// Run executes the load test. o is used like runner.Run options (hosts,
// redactor, variables...); each iteration gets fresh captured variables.
// Schedule(profile).MaxVUs goroutines run; a VU above the current target VU
// count (VUsAt) waits instead of sending.
func Run(ctx context.Context, items []discover.Item, o runner.Options, c Config) (Report, error) {
	var p Profile
	if c.Profile != nil {
		p = *c.Profile
	} else {
		p = Profile{Kind: KindFixed, VUs: c.VUs, Duration: c.Duration, RPS: c.RPS}
	}
	if err := p.Validate(); err != nil {
		return Report{}, err
	}
	sched := ScheduleOf(p)
	if o.Redactor == nil {
		o.Redactor = runner.NewRedactor()
	}
	stopCtx, stop := context.WithTimeout(ctx, time.Duration(sched.TotalSeconds*float64(time.Second)))
	defer stop()
	var lim *rate.Limiter
	if p.RPS > 0 {
		lim = rate.NewLimiter(rate.Limit(p.RPS), 1)
	}
	var started atomic.Int64 // requests admitted by Pace
	o.Pace = func(context.Context) error {
		if stopCtx.Err() != nil {
			return runner.ErrStopped
		}
		if lim != nil {
			if err := lim.Wait(stopCtx); err != nil {
				return runner.ErrStopped
			}
		}
		if started.Add(1) > MaxRequests {
			stop()
			return runner.ErrStopped
		}
		return nil
	}
	o.OnResult = nil

	var mu sync.Mutex
	var samples []float64
	status := map[string]int{}
	reasons := map[string]int{}
	var nReq, nErr, nChk int64
	skipped := 0
	type perItem struct {
		samples []float64
		errors  int
		checks  int
	}
	per := make([]perItem, len(items))
	// record adds one iteration's results; it reports whether every request ran to the end (none cut off by the stop).
	record := func(rs []runner.Result) bool {
		mu.Lock()
		defer mu.Unlock()
		complete := true
		for i, r := range rs {
			if r.Stopped {
				complete = false
				continue
			}
			if r.Skipped {
				skipped++
				continue
			}
			ms := float64(r.Duration.Microseconds()) / 1000
			samples = append(samples, ms)
			if i < len(per) {
				per[i].samples = append(per[i].samples, ms)
			}
			atomic.AddInt64(&nReq, 1)
			key := "error"
			if r.Sent {
				key = fmt.Sprint(r.Status)
			}
			status[key]++
			if !r.Passed {
				// HTTP / network error (not sent, unexpected status) vs a failed
				// assertion on an otherwise good response: counted apart.
				if r.Sent && r.StatusPassed {
					atomic.AddInt64(&nChk, 1)
					if i < len(per) {
						per[i].checks++
					}
				} else {
					atomic.AddInt64(&nErr, 1)
					if i < len(per) {
						per[i].errors++
					}
				}
				reason := r.Reason
				if reason == "" {
					reason = "failed"
				}
				reasons[reason]++
			}
		}
		return complete
	}

	begin := time.Now()
	done := make(chan struct{})
	if c.Progress != nil {
		iv := c.ProgressInterval
		if iv <= 0 {
			iv = 5 * time.Second
		}
		go func() {
			t := time.NewTicker(iv)
			defer t.Stop()
			for {
				select {
				case <-done:
					return
				case <-t.C:
					c.Progress(time.Since(begin), atomic.LoadInt64(&nReq), atomic.LoadInt64(&nErr))
				}
			}
		}()
	}
	var wg sync.WaitGroup
	var claimed, completed atomic.Int64
	limit := int64(0)
	if p.Iterations != nil {
		limit = int64(*p.Iterations)
	}
	for v := 0; v < sched.MaxVUs; v++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			attempts := 0
			iteration := 0
			vo := o
			vo.Pace = func(pc context.Context) error {
				err := o.Pace(pc)
				if err == nil {
					attempts++
				}
				return err
			}
			for stopCtx.Err() == nil {
				if idx >= VUsAt(sched, time.Since(begin).Seconds()) {
					if !sleep(stopCtx, 100*time.Millisecond) {
						return
					}
					continue
				}
				if limit > 0 && claimed.Add(1) > limit {
					return
				}
				before := attempts
				vo.Captured = nil // fresh per iteration
				// {{$vu}} (1-based VU number) and {{$iteration}} (1-based, per VU); dynamic built-ins always on in a load run.
				iteration++
				vo.Maps = append([]model.VarMap{{"$vu": strconv.Itoa(idx + 1), "$iteration": strconv.Itoa(iteration), model.DynamicKey: "1"}}, o.Maps...)
				// In-flight requests finish with their own timeout; only new sends stop.
				s := runner.Run(ctx, items, vo)
				if record(s.Results) && attempts > before {
					completed.Add(1)
				}
				if attempts == before {
					return // nothing reached the network (skipped, unresolved, blocked): do not spin
				}
				if p.ThinkTime > 0 && !sleep(stopCtx, p.ThinkTime) {
					return
				}
			}
		}(v)
	}
	wg.Wait()
	close(done)
	elapsed := time.Since(begin)
	if ctx.Err() != nil && !errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return Report{}, ctx.Err()
	}

	rep := Report{Profile: p.Kind, MaxVUs: sched.MaxVUs, VUs: sched.MaxVUs, Iterations: int(completed.Load()), DurationSeconds: round(elapsed.Seconds(), 3), TargetRPS: p.RPS, Requests: len(samples), Errors: int(nErr), FailedChecks: int(nChk), Status: status, Skipped: skipped,
		StoppedAtRequest: started.Load() > MaxRequests}
	if rep.Requests > 0 {
		rep.ErrorRate = round(float64(rep.Errors)/float64(rep.Requests), 4)
		rep.FailedCheckRate = round(float64(rep.FailedChecks)/float64(rep.Requests), 4)
		rep.RPS = round(float64(rep.Requests)/elapsed.Seconds(), 2)
		rep.LatencyMs = summarize(samples)
	}
	rep.PerRequest = make([]RequestStats, len(items))
	for i, it := range items {
		rs := RequestStats{Name: it.Label, Requests: len(per[i].samples), Errors: per[i].errors, FailedChecks: per[i].checks}
		if rs.Requests > 0 {
			rs.ErrorRate = round(float64(rs.Errors)/float64(rs.Requests), 4)
			rs.FailedCheckRate = round(float64(rs.FailedChecks)/float64(rs.Requests), 4)
			rs.RPS = round(float64(rs.Requests)/elapsed.Seconds(), 2)
			rs.LatencyMs = summarize(per[i].samples)
		}
		rep.PerRequest[i] = rs
	}
	rep.Threshold = EvaluateThreshold(rep.LatencyMs.P95, rep.Requests, p.P95ThresholdMs)
	for r, n := range reasons {
		rep.TopErrors = append(rep.TopErrors, ErrorCount{Reason: r, Count: n})
	}
	sort.Slice(rep.TopErrors, func(i, j int) bool {
		if rep.TopErrors[i].Count != rep.TopErrors[j].Count {
			return rep.TopErrors[i].Count > rep.TopErrors[j].Count
		}
		return rep.TopErrors[i].Reason < rep.TopErrors[j].Reason
	})
	if len(rep.TopErrors) > 5 {
		rep.TopErrors = rep.TopErrors[:5]
	}
	return rep, nil
}

// summarize computes nearest-rank percentiles over exact samples.
func summarize(s []float64) Latency {
	sort.Float64s(s)
	sum := 0.0
	for _, v := range s {
		sum += v
	}
	return Latency{Min: round(s[0], 2), Mean: round(sum/float64(len(s)), 2), P50: round(Percentile(s, 50), 2), P90: round(Percentile(s, 90), 2), P95: round(Percentile(s, 95), 2), P99: round(Percentile(s, 99), 2), Max: round(s[len(s)-1], 2)}
}

// Percentile is the nearest-rank percentile of sorted samples.
func Percentile(sorted []float64, p float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	i := int(math.Ceil(p/100*float64(len(sorted)))) - 1
	if i < 0 {
		i = 0
	}
	if i >= len(sorted) {
		i = len(sorted) - 1
	}
	return sorted[i]
}

func round(v float64, d int) float64 {
	p := math.Pow(10, float64(d))
	return math.Round(v*p) / p
}

// sleep waits d; false when ctx ended first.
func sleep(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}
