package app

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/build"
	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/httpx"
	"github.com/Shuraim66/plainwire/cli/internal/load"
	"github.com/Shuraim66/plainwire/cli/internal/model"
	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

const loadWarning = `plainwire load: WARNING: this generates load. Only run it against hosts you own or are allowed to test.
Load against third-party services can break their terms and harm other users.`

func loadCmd(args []string, env Env) int {
	fs := flag.NewFlagSet("plainwire load", flag.ContinueOnError)
	fs.SetOutput(env.Stderr)
	var c config
	var cfg load.Config
	var p load.Profile
	var baseVUs, iterations int
	var thresholdP95 float64
	var thinkTime time.Duration
	fs.StringVar(&c.envName, "env", "", "environment `name` from environments.json (also loads .env.<name>)")
	fs.Var(&c.vars, "var", "set a variable, `key=value` (repeatable; highest precedence)")
	fs.Var(&c.osVars, "var-from-env", "copy the process environment variable `NAME` into variables (repeatable)")
	fs.StringVar(&c.root, "root", "", "project `dir` holding .env files (default: current directory)")
	fs.StringVar(&c.envFile, "environments", "", "path to environments.json")
	fs.Var(&c.allowHosts, "allow-host", "origin allowed to receive load, e.g. https://staging.example.com (repeatable; required without an interactive terminal)")
	fs.DurationVar(&c.timeout, "timeout", 30*time.Second, "per-request `timeout`")
	fs.BoolVar(&c.filesOutsideRoot, "allow-files-outside-root", false, "let file uploads and client certificates read files outside --root")
	fs.BoolVar(&c.strictTLS, "strict-tls", false, "always verify TLS certificates")
	fs.StringVar(&c.reporter, "reporter", "table", "output `format`: table or json")
	fs.StringVar(&c.output, "output", "", "write the report to `file` (default: stdout)")
	fs.StringVar(&p.Kind, "profile", load.KindFixed, "load profile: fixed, ramp, spike or peak")
	fs.IntVar(&p.VUs, "vus", load.DefaultVUs, fmt.Sprintf("virtual users: the target (fixed, ramp) or the peak (spike, peak) (1-%d)", load.MaxVUs))
	fs.DurationVar(&p.Duration, "duration", load.DefaultSeconds*time.Second, fmt.Sprintf("test `duration` (1s-%s): the total for fixed, spike and peak, the hold at --vus for ramp", load.MaxDuration))
	fs.DurationVar(&p.RampUp, "ramp-up", 0, "ramp profile: time to climb from 0 to --vus")
	fs.DurationVar(&p.RampDown, "ramp-down", 0, "ramp profile: time to fall from --vus to 0")
	fs.IntVar(&baseVUs, "base-vus", 0, "spike and peak profiles: baseline VUs (default: --vus / 10, at least 1)")
	fs.IntVar(&iterations, "iterations", 0, "fixed profile: stop after this many iterations (loops over the requests) across all VUs; --duration stays the time limit")
	fs.DurationVar(&thinkTime, "think-time", 0, "pause after each iteration, per VU (0-1m0s)")
	fs.Float64Var(&thresholdP95, "threshold-p95", 0, "fail the run (exit 1) when p95 latency is above this many `ms`")
	fs.IntVar(&p.RPS, "rps", 0, fmt.Sprintf("cap total requests per second (0 = no cap, max %d)", load.MaxRPS))
	fs.Usage = func() {
		fmt.Fprint(env.Stderr, "Usage: plainwire load <request file or folder> [flags]\n\nRuns the requests in a loop with virtual users following a load profile (fixed, ramp, spike or peak) and reports throughput, errors, per-request stats and latency percentiles.\nOnly against hosts you own: origins must be pinned with --allow-host or confirmed interactively (loopback is always allowed).\n\nFlags:\n")
		fs.PrintDefaults()
	}
	var positional []string
	rest := args
	for {
		if err := fs.Parse(rest); err != nil {
			if errors.Is(err, flag.ErrHelp) {
				return ExitOK
			}
			return ExitUsage
		}
		if fs.NArg() == 0 {
			break
		}
		positional = append(positional, fs.Arg(0))
		rest = fs.Args()[1:]
	}
	if len(positional) != 1 {
		fmt.Fprintln(env.Stderr, "plainwire load: give exactly one request file or folder")
		return ExitUsage
	}
	fs.Visit(func(f *flag.Flag) {
		switch f.Name {
		case "base-vus":
			p.BaseVUs = &baseVUs
		case "iterations":
			p.Iterations = &iterations
		case "think-time":
			p.ThinkSet, p.ThinkTime = true, thinkTime
		case "threshold-p95":
			p.P95ThresholdMs = &thresholdP95
		}
	})
	if err := p.Validate(); err != nil {
		fmt.Fprintf(env.Stderr, "plainwire load: %v\n", err)
		return ExitUsage
	}
	cfg.Profile = &p
	sched := load.ScheduleOf(p)
	if c.reporter != "table" && c.reporter != "json" {
		fmt.Fprintf(env.Stderr, "plainwire load: unknown --reporter %q (want table or json)\n", c.reporter)
		return ExitUsage
	}
	cwd, err := env.Getwd()
	if err != nil {
		fmt.Fprintf(env.Stderr, "plainwire load: %v\n", err)
		return ExitUsage
	}
	if c.root == "" {
		c.root = cwd
	} else if !filepath.IsAbs(c.root) {
		c.root = filepath.Join(cwd, c.root)
	}
	c.path = positional[0]
	if !filepath.IsAbs(c.path) {
		c.path = filepath.Join(cwd, c.path)
	}
	maps, red, err := loadVars(c, env)
	if err != nil {
		fmt.Fprintf(env.Stderr, "plainwire load: %s\n", red.Redact(err.Error()))
		return ExitUsage
	}
	items, err := discover.Discover(c.path)
	discover.ApplyFolderSettings(items, FolderBoundary(c.path, c.root))
	if err != nil || len(items) == 0 {
		if err == nil {
			err = fmt.Errorf("no request files found in %s", c.path)
		}
		fmt.Fprintf(env.Stderr, "plainwire load: %v\n", err)
		return ExitUsage
	}
	fmt.Fprintln(env.Stderr, loadWarning)
	if w := load.HighLoadWarning(sched.MaxVUs); w != "" {
		fmt.Fprintf(env.Stderr, "plainwire load: WARNING: %s\n", w)
	}

	// Host gate: every target origin must be loopback, pinned or confirmed.
	pinned, err := runner.NewHostPolicy(c.allowHosts)
	if err != nil {
		fmt.Fprintf(env.Stderr, "plainwire load: %v\n", err)
		return ExitUsage
	}
	origins, err := targetOrigins(items, maps)
	if err != nil {
		fmt.Fprintf(env.Stderr, "plainwire load: %s\n", red.Redact(err.Error()))
		return ExitUsage
	}
	var need []string
	for _, o := range origins {
		u, _ := url.Parse(o)
		if runner.IsLocal(u.Hostname()) || (pinned.Pinned() && pinned.Check(u) == nil) {
			continue
		}
		need = append(need, o)
	}
	if len(need) > 0 {
		if env.IsTTY == nil || !env.IsTTY() || env.Stdin == nil {
			fmt.Fprintf(env.Stderr, "plainwire load: refusing to send load to %s: pin each origin with --allow-host (no interactive terminal to confirm)\n", strings.Join(need, ", "))
			return ExitUsage
		}
		fmt.Fprintf(env.Stderr, "plainwire load: %s will send to:\n  %s\nType yes to confirm you own or may load-test these hosts: ", loadDescription(p, sched), strings.Join(need, "\n  "))
		line, _ := bufio.NewReader(env.Stdin).ReadString('\n')
		if strings.TrimSpace(line) != "yes" {
			fmt.Fprintln(env.Stderr, "plainwire load: not confirmed, nothing was sent")
			return ExitUsage
		}
	}
	// Pin the run to exactly these origins: a redirect or captured value cannot move load elsewhere.
	policy, _ := runner.NewHostPolicy(origins)

	opts := runner.Options{Maps: maps, Redactor: red, Timeout: c.timeout, Hosts: policy, UserAgent: "plainwire-cli/" + Version + " (load)",
		StrictTLS: c.strictTLS, ReadFile: build.NewFileReader(c.root, c.filesOutsideRoot)}
	cfg.ProgressInterval = 5 * time.Second
	cfg.Progress = func(el time.Duration, n, e int64) {
		fmt.Fprintf(env.Stderr, "plainwire load: %4.0fs  %d requests, %d errors\n", el.Seconds(), n, e)
	}
	fmt.Fprintf(env.Stderr, "plainwire load: running %s...\n", loadDescription(p, sched))
	rep, err := load.Run(context.Background(), items, opts, cfg)
	if err != nil {
		fmt.Fprintf(env.Stderr, "plainwire load: %v\n", err)
		return ExitUsage
	}
	w, closeFn, err := outWriter(c.output, env.Stdout)
	if err != nil {
		fmt.Fprintf(env.Stderr, "plainwire load: %v\n", err)
		return ExitUsage
	}
	if c.reporter == "json" {
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		err = enc.Encode(rep)
	} else {
		err = writeLoadTable(w, rep)
	}
	if cerr := closeFn(); err == nil {
		err = cerr
	}
	if err != nil {
		fmt.Fprintf(env.Stderr, "plainwire load: writing report: %v\n", err)
		return ExitUsage
	}
	if rep.Requests == 0 || rep.Errors > 0 || rep.FailedChecks > 0 || (rep.Threshold != nil && !rep.Threshold.Pass) {
		return ExitFailed
	}
	return ExitOK
}

// loadDescription is the one-line summary of what will run, e.g. "ramp profile, up to 50 VUs for 1m30s at most 20 req/s".
func loadDescription(p load.Profile, s load.Schedule) string {
	total := time.Duration(s.TotalSeconds * float64(time.Second)).Round(time.Millisecond)
	d := fmt.Sprintf("%s profile, up to %d VUs for %s", p.Kind, s.MaxVUs, total)
	if p.Iterations != nil {
		d += fmt.Sprintf(" or %d iterations", *p.Iterations)
	}
	return d + rpsNote(p.RPS)
}

func rpsNote(rps int) string {
	if rps > 0 {
		return fmt.Sprintf(" at most %d req/s", rps)
	}
	return ""
}

// targetOrigins resolves every runnable request's URL origin (sorted, unique).
func targetOrigins(items []discover.Item, maps []model.VarMap) ([]string, error) {
	seen := map[string]bool{}
	var out []string
	for _, it := range items {
		if it.Request == nil || (it.Request.Protocol != "" && it.Request.Protocol != "http") {
			continue
		}
		b := build.Build(it.Request, maps)
		u, err := url.Parse(b.URL)
		if err != nil || u.Host == "" || strings.Contains(u.Host, "{{") {
			return nil, fmt.Errorf("%s: the URL host must resolve before a load test (got %q)", it.Label, b.URL)
		}
		if err := httpx.CheckScheme(u); err != nil {
			return nil, fmt.Errorf("%s: %v", it.Label, err)
		}
		o := httpx.Origin(u)
		if !seen[o] {
			seen[o] = true
			out = append(out, o)
		}
	}
	sort.Strings(out)
	if len(out) == 0 {
		return nil, errors.New("no HTTP requests to load-test (WebSocket, SSE, gRPC and Socket.IO are not supported)")
	}
	return out, nil
}

func writeLoadTable(w io.Writer, r load.Report) error {
	var b strings.Builder
	fmt.Fprintf(&b, "profile        %s\n", r.Profile)
	fmt.Fprintf(&b, "VUs            %d (max)\n", r.MaxVUs)
	fmt.Fprintf(&b, "iterations     %d\n", r.Iterations)
	fmt.Fprintf(&b, "duration       %.1fs\n", r.DurationSeconds)
	if r.TargetRPS > 0 {
		fmt.Fprintf(&b, "target rate    %d req/s\n", r.TargetRPS)
	}
	fmt.Fprintf(&b, "requests       %d (%.2f req/s)\n", r.Requests, r.RPS)
	fmt.Fprintf(&b, "errors         %d (%.2f%%) HTTP / network\n", r.Errors, r.ErrorRate*100)
	fmt.Fprintf(&b, "failed checks  %d (%.2f%%) assertions on a good status\n", r.FailedChecks, r.FailedCheckRate*100)
	l := r.LatencyMs
	fmt.Fprintf(&b, "latency (ms)   min %.2f  mean %.2f  p50 %.2f  p90 %.2f  p95 %.2f  p99 %.2f  max %.2f\n", l.Min, l.Mean, l.P50, l.P90, l.P95, l.P99, l.Max)
	if t := r.Threshold; t != nil {
		verdict, op := "PASS", "<="
		if !t.Pass {
			verdict, op = "FAIL", ">"
			if r.Requests == 0 {
				op = "(no requests) vs"
			}
		}
		fmt.Fprintf(&b, "threshold      p95 %.2f ms %s %.2f ms: %s\n", t.P95Ms, op, t.P95ThresholdMs, verdict)
	}
	if len(r.PerRequest) > 0 {
		fmt.Fprintf(&b, "\n%-30s %9s %9s %9s %9s %9s %9s %8s %8s\n", "request", "requests", "req/s", "avg ms", "min ms", "max ms", "p90 ms", "error %", "check %")
		for _, q := range r.PerRequest {
			fmt.Fprintf(&b, "%-30s %9d %9.2f %9.2f %9.2f %9.2f %9.2f %8.2f %8.2f\n", q.Name, q.Requests, q.RPS, q.LatencyMs.Mean, q.LatencyMs.Min, q.LatencyMs.Max, q.LatencyMs.P90, q.ErrorRate*100, q.FailedCheckRate*100)
		}
		b.WriteString("\n")
	}
	keys := make([]string, 0, len(r.Status))
	for k := range r.Status {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var parts []string
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s: %d", k, r.Status[k]))
	}
	fmt.Fprintf(&b, "status         %s\n", strings.Join(parts, ", "))
	for _, e := range r.TopErrors {
		fmt.Fprintf(&b, "  %6d x %s\n", e.Count, e.Reason)
	}
	if r.Skipped > 0 {
		fmt.Fprintf(&b, "skipped        %d (streaming requests are not load-tested)\n", r.Skipped)
	}
	if r.StoppedAtRequest {
		fmt.Fprintf(&b, "note           stopped at the %d request cap\n", load.MaxRequests)
	}
	_, err := io.WriteString(w, b.String())
	return err
}
