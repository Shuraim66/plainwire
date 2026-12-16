// Package app implements the plainwire command line.
package app

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http/cookiejar"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/build"
	"github.com/Shuraim66/plainwire/cli/internal/data"
	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/model"
	"github.com/Shuraim66/plainwire/cli/internal/report"
	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

// Exit codes.
const (
	ExitOK     = 0 // every request passed
	ExitFailed = 1 // at least one request failed
	ExitUsage  = 2 // usage or configuration error
)

// Version is set at build time with -ldflags "-X .../app.Version=x.y.z".
var Version = "0.1.0-dev"

// Env abstracts the process environment for tests.
type Env struct {
	Stdout, Stderr io.Writer
	Getenv         func(string) string
	Getwd          func() (string, error)
	Run            func(ctx context.Context, items []discover.Item, o runner.Options) runner.Summary
	// Stdin and IsTTY are used by "plainwire load" to confirm target hosts.
	Stdin io.Reader
	IsTTY func() bool
}

// Main runs the CLI and returns the exit code.
func Main(args []string, env Env) int {
	if env.Getenv == nil {
		env.Getenv = os.Getenv
	}
	if env.Getwd == nil {
		env.Getwd = os.Getwd
	}
	if env.Run == nil {
		env.Run = runner.Run
	}
	if len(args) == 0 {
		usage(env.Stderr)
		return ExitUsage
	}
	switch args[0] {
	case "-v", "--version", "version":
		fmt.Fprintf(env.Stdout, "plainwire %s\n", Version)
		return ExitOK
	case "-h", "--help", "help":
		usage(env.Stdout)
		return ExitOK
	case "run":
		return runCmd(args[1:], env)
	case "load":
		return loadCmd(args[1:], env)
	case "mcp":
		return mcpCmd(args[1:], env)
	default:
		fmt.Fprintf(env.Stderr, "plainwire: unknown command %q\n\n", args[0])
		usage(env.Stderr)
		return ExitUsage
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `plainwire - run Plainwire request files from the command line

Usage:
  plainwire run [path] [flags]   run a request file or a folder of them (default: plainwire/, or legacy api/)
  plainwire load <path> [flags]  short load test: VUs, duration, rate cap; throughput, errors, p50/p95/p99
  plainwire mcp [flags]          MCP server on stdio for AI agents (loopback + allowlisted hosts only, secrets masked)
  plainwire --version            print the version
  plainwire help                 show this help

Run "plainwire run --help" or "plainwire load --help" or "plainwire mcp --help" for flags.
`)
}

type multi []string

func (m *multi) String() string     { return strings.Join(*m, ",") }
func (m *multi) Set(v string) error { *m = append(*m, v); return nil }

type config struct {
	path, root, envName, envFile      string
	vars, osVars, allowHosts          multi
	allowUnresolved, verbose, cookies bool
	strictTLS, filesOutsideRoot       bool
	reporter, output                  string
	timeout                           time.Duration
	dataFile                          string
	iterations, parallel              int
}

func runCmd(args []string, env Env) int {
	fs := flag.NewFlagSet("plainwire run", flag.ContinueOnError)
	fs.SetOutput(env.Stderr)
	var c config
	fs.StringVar(&c.envName, "env", "", "environment `name` from environments.json (also loads .env.<name>)")
	fs.Var(&c.vars, "var", "set a variable, `key=value` (repeatable; highest precedence)")
	fs.Var(&c.osVars, "var-from-env", "copy the process environment variable `NAME` into variables (repeatable)")
	fs.StringVar(&c.root, "root", "", "project `dir` holding .env files (default: current directory)")
	fs.StringVar(&c.envFile, "environments", "", "path to environments.json (default: nearest one from the run path up to --root)")
	fs.Var(&c.allowHosts, "allow-host", "only send to this `origin`, e.g. https://api.example.com (repeatable)")
	fs.BoolVar(&c.allowUnresolved, "allow-unresolved", false, "send requests with unresolved {{variables}} literally instead of failing them")
	fs.StringVar(&c.reporter, "reporter", "table", "output `format`: table, json, junit or html")
	fs.StringVar(&c.output, "output", "", "write the json/junit/html report to `file` (default: stdout)")
	fs.StringVar(&c.dataFile, "data", "", "data `file` (.csv with a header row, or .json array of objects): one iteration per row, columns become {{variables}}")
	fs.IntVar(&c.iterations, "iterations", 0, "run the collection `n` times (default: one per data row, or 1); more iterations than rows reuse rows in order")
	fs.IntVar(&c.parallel, "parallel", 1, "run up to `n` iterations at the same time (1-16); each iteration keeps its own order, captures and cookies")
	fs.DurationVar(&c.timeout, "timeout", 30*time.Second, "per-request `timeout`")
	fs.BoolVar(&c.cookies, "cookies", false, "keep cookies from Set-Cookie for the rest of the run, in memory only (never written to disk)")
	fs.BoolVar(&c.filesOutsideRoot, "allow-files-outside-root", false, "let file uploads read files outside --root (refused by default, so a shared request file cannot upload e.g. ~/.ssh keys)")
	fs.BoolVar(&c.strictTLS, "strict-tls", false, "always verify TLS certificates, ignoring \"verifySsl\": false in request files (recommended in CI)")
	fs.BoolVar(&c.verbose, "verbose", false, "show masked request/response summaries")
	fs.Usage = func() {
		w := fs.Output()
		fmt.Fprint(w, `Usage: plainwire run [path] [flags]

Runs every request file under path (default: plainwire/, or legacy api/) in tree order, or a
single request file. Exit code 0 when all pass, 1 when any fail, 2 on a
usage or configuration error.

Variable precedence (first match wins):
  --var  >  --var-from-env  >  .env.<env>  >  environments.json[env]  >  .env
The process environment is never read unless named with --var-from-env.

Flags:
`)
		fs.PrintDefaults()
	}
	// Allow flags after the path: split positional args out ourselves.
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
	if len(positional) > 1 {
		fmt.Fprintf(env.Stderr, "plainwire run: expected at most one path, got %d\n", len(positional))
		return ExitUsage
	}
	if c.reporter != "table" && c.reporter != "json" && c.reporter != "junit" && c.reporter != "html" {
		fmt.Fprintf(env.Stderr, "plainwire run: unknown --reporter %q (want table, json, junit or html)\n", c.reporter)
		return ExitUsage
	}
	if _, _, err := runner.Plan(nil, c.iterations, c.parallel); err != nil || c.iterations < 0 {
		if err == nil {
			err = fmt.Errorf("--iterations must be 1 to %d", runner.MaxIterations)
		}
		fmt.Fprintf(env.Stderr, "plainwire run: %v\n", err)
		return ExitUsage
	}
	if c.timeout <= 0 {
		fmt.Fprintln(env.Stderr, "plainwire run: --timeout must be positive")
		return ExitUsage
	}
	cwd, err := env.Getwd()
	if err != nil {
		fmt.Fprintf(env.Stderr, "plainwire run: %v\n", err)
		return ExitUsage
	}
	if c.root == "" {
		c.root = cwd
	} else if !filepath.IsAbs(c.root) {
		c.root = filepath.Join(cwd, c.root)
	}
	c.path = DefaultRequestsDir(cwd)
	if len(positional) == 1 {
		c.path = positional[0]
		if !filepath.IsAbs(c.path) {
			c.path = filepath.Join(cwd, c.path)
		}
	}

	maps, red, err := loadVars(c, env)
	if err != nil {
		fmt.Fprintf(env.Stderr, "plainwire run: %s\n", red.Redact(err.Error()))
		return ExitUsage
	}
	hosts, err := runner.NewHostPolicy(c.allowHosts)
	if err != nil {
		fmt.Fprintf(env.Stderr, "plainwire run: %v\n", err)
		return ExitUsage
	}
	items, err := discover.Discover(c.path)
	if err != nil {
		fmt.Fprintf(env.Stderr, "plainwire run: %v\n", err)
		return ExitUsage
	}
	discover.ApplyFolderSettings(items, FolderBoundary(c.path, c.root))
	if len(items) == 0 {
		fmt.Fprintf(env.Stderr, "plainwire run: no request files found in %s\n", c.path)
		return ExitUsage
	}
	if !hosts.Pinned() {
		fmt.Fprintln(env.Stderr, "plainwire: note: no --allow-host given, requests may go to any host. Pin hosts in CI.")
	}
	var tlsOff []string
	for _, it := range items {
		if it.Request != nil && it.Request.Settings.SkipTLSVerify {
			tlsOff = append(tlsOff, it.Label)
		}
	}
	if len(tlsOff) > 0 {
		if c.strictTLS {
			fmt.Fprintf(env.Stderr, "plainwire: note: --strict-tls: verifying TLS certificates for %d request(s) that turn verification off: %s\n", len(tlsOff), strings.Join(tlsOff, ", "))
		} else {
			fmt.Fprintf(env.Stderr, "plainwire: WARNING: TLS certificate verification is OFF for %d request(s) (settings.verifySsl = false): %s. Use --strict-tls to force it on.\n", len(tlsOff), strings.Join(tlsOff, ", "))
		}
	}
	// Label request files relative to the run folder's parent for readability.
	opts := runner.Options{
		Maps: maps, Redactor: red, Timeout: c.timeout, AllowUnresolved: c.allowUnresolved,
		Hosts: hosts, UserAgent: "plainwire-cli/" + Version, StrictTLS: c.strictTLS,
		ReadFile: build.NewFileReader(c.root, c.filesOutsideRoot),
	}
	if c.cookies {
		jar, _ := cookiejar.New(nil) // error is always nil with nil options
		opts.Jar = jar
	}
	var rows []model.VarMap
	if c.dataFile != "" {
		dp := c.dataFile
		if !filepath.IsAbs(dp) {
			dp = filepath.Join(cwd, dp)
		}
		if rows, err = data.Load(dp); err != nil {
			fmt.Fprintf(env.Stderr, "plainwire run: %v\n", err)
			return ExitUsage
		}
		if len(rows) == 0 {
			fmt.Fprintln(env.Stderr, "plainwire run: the data file has no rows")
			return ExitUsage
		}
	}
	var s runner.Summary
	iterated := rows != nil || c.iterations > 1 || c.parallel > 1
	n, par := 1, 1
	if iterated {
		n, par, _ = runner.Plan(rows, c.iterations, c.parallel)
		if par > 1 && c.cookies {
			opts.Jar = nil
		}
		// Data columns sit just below --var (maps[0]) and above everything else.
		s, err = runner.RunIterations(context.Background(), items, opts, runner.IterOptions{Rows: rows, Count: c.iterations, Parallel: c.parallel, DataIndex: 1, OwnJars: par > 1 && c.cookies})
		if err != nil {
			fmt.Fprintf(env.Stderr, "plainwire run: %v\n", err)
			return ExitUsage
		}
	} else {
		s = env.Run(context.Background(), items, opts)
	}

	meta := report.Meta{Version: Version, Path: c.path, Environment: c.envName, Iterations: n, Parallel: par}
	if c.dataFile != "" {
		meta.DataFile = filepath.Base(c.dataFile)
	}
	var rerr error
	switch c.reporter {
	case "table":
		rerr = report.Table(env.Stdout, s, c.verbose)
	default:
		w, closeFn, err := outWriter(c.output, env.Stdout)
		if err != nil {
			fmt.Fprintf(env.Stderr, "plainwire run: %v\n", err)
			return ExitUsage
		}
		switch c.reporter {
		case "json":
			rerr = report.JSON(w, s, meta)
		case "html":
			rerr = report.HTML(w, s, meta)
		default:
			rerr = report.JUnit(w, s, meta)
		}
		if cerr := closeFn(); rerr == nil {
			rerr = cerr
		}
		if c.output != "" {
			// Keep a short human summary on stderr when the report goes to a file.
			fmt.Fprintf(env.Stderr, "plainwire: %d passed, %d failed, report written to %s\n", s.Passed, s.Failed, c.output)
		}
	}
	if rerr != nil {
		fmt.Fprintf(env.Stderr, "plainwire run: writing report: %v\n", rerr)
		return ExitUsage
	}
	if s.Failed > 0 {
		return ExitFailed
	}
	return ExitOK
}

func outWriter(path string, stdout io.Writer) (io.Writer, func() error, error) {
	if path == "" {
		return stdout, func() error { return nil }, nil
	}
	if dir := filepath.Dir(path); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, nil, err
		}
	}
	f, err := os.Create(path)
	if err != nil {
		return nil, nil, err
	}
	return f, f.Close, nil
}

// loadVars builds the variable maps in precedence order and a redactor.
// Masked in all output: every value from .env files and --var-from-env (that
// is where secrets live), plus values of secret-looking names (token, key,
// password, auth...) from --var and environments.json. Other --var and
// environments.json values, such as baseUrl, stay visible so reports show
// which host was called.
func loadVars(c config, env Env) ([]model.VarMap, *runner.Redactor, error) {
	red := runner.NewRedactor()
	var maps []model.VarMap

	cli := model.VarMap{}
	for _, kv := range c.vars {
		k, v, ok := strings.Cut(kv, "=")
		if !ok || strings.TrimSpace(k) == "" {
			return nil, red, fmt.Errorf("invalid --var %q: want key=value", k)
		}
		cli[strings.TrimSpace(k)] = v
	}
	red.AddMap(cli, true)
	maps = append(maps, cli)

	osm := model.VarMap{}
	for _, name := range c.osVars {
		v, ok := lookupEnv(env, name)
		if !ok {
			return nil, red, fmt.Errorf("--var-from-env %s: not set in the environment", name)
		}
		osm[name] = v
	}
	red.AddMap(osm, false)
	maps = append(maps, osm)

	if c.envName != "" {
		if strings.ContainsAny(c.envName, `/\`) || c.envName == "." || c.envName == ".." || model.UnsafeKeys[c.envName] {
			return nil, red, fmt.Errorf("invalid environment name %q", c.envName)
		}
		m, err := readEnvDotenv(c.root, c.envName)
		if err != nil {
			return nil, red, err
		}
		red.AddMap(m, false)
		maps = append(maps, m)

		envPath := c.envFile
		if envPath == "" {
			envPath = findEnvironments(c.path, c.root)
		}
		if envPath == "" {
			return nil, red, fmt.Errorf("--env %s: no environments.json found (use --environments)", c.envName)
		}
		data, err := os.ReadFile(envPath)
		if err != nil {
			return nil, red, err
		}
		envs, err := model.ParseEnvironments(data)
		if err != nil {
			return nil, red, fmt.Errorf("%s: %v", envPath, err)
		}
		em, ok := envs[c.envName]
		if !ok {
			return nil, red, fmt.Errorf("environment %q not found in %s", c.envName, envPath)
		}
		red.AddMap(em, true)
		maps = append(maps, em)
	}

	base, err := readDotenv(filepath.Join(c.root, ".env"))
	if err != nil {
		return nil, red, err
	}
	red.AddMap(base, false)
	maps = append(maps, base, model.DynamicVars) // {{$uuid}} etc. on send; any real variable wins
	return maps, red, nil
}

func lookupEnv(env Env, name string) (string, bool) {
	if v := env.Getenv(name); v != "" {
		return v, true
	}
	return "", false
}

// readDotenv returns an empty map when the file does not exist.
func readDotenv(path string) (model.VarMap, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return model.VarMap{}, nil
	}
	if err != nil {
		return nil, err
	}
	return model.ParseDotenv(string(data)), nil
}

// findEnvironments looks for environments.json in the run folder (or the
// file's folder) and its ancestors, stopping at root.
func findEnvironments(path, root string) string {
	dir := path
	if st, err := os.Stat(path); err == nil && !st.IsDir() {
		dir = filepath.Dir(path)
	}
	rootAbs, _ := filepath.Abs(root)
	for {
		cand := filepath.Join(dir, "environments.json")
		if st, err := os.Stat(cand); err == nil && st.Mode().IsRegular() {
			return cand
		}
		abs, _ := filepath.Abs(dir)
		parent := filepath.Dir(dir)
		if abs == rootAbs || parent == dir {
			return ""
		}
		dir = parent
	}
}

// DefaultRequestsDir returns the folder `plainwire run` uses when no path is
// given: plainwire/ (the extension default), falling back to a legacy api/
// folder when only that one exists.
func DefaultRequestsDir(cwd string) string {
	primary := filepath.Join(cwd, "plainwire")
	if st, err := os.Stat(primary); err == nil && st.IsDir() {
		return primary
	}
	legacy := filepath.Join(cwd, "api")
	if st, err := os.Stat(legacy); err == nil && st.IsDir() {
		return legacy
	}
	return primary
}

// envSlug mirrors the extension's slugify for ASCII names: the importer writes
// secrets for environment "Opensearch" to .env.opensearch.
func envSlug(name string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(name) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '.' || r == '_' || r == '-' {
			if r == '-' {
				if dash {
					continue
				}
				dash = true
			} else {
				dash = false
			}
			b.WriteRune(r)
			continue
		}
		if !dash {
			b.WriteByte('-')
			dash = true
		}
	}
	return strings.Trim(b.String(), "-.")
}

// readEnvDotenv loads the secrets file for an environment: .env.<slug> (what
// the importers write, and what the extension reads first), then .env.<name>
// exactly as given.
func readEnvDotenv(root, name string) (model.VarMap, error) {
	tried := map[string]bool{}
	for _, cand := range []string{envSlug(name), name} {
		if cand == "" || cand == "." || cand == ".." || tried[cand] {
			continue
		}
		tried[cand] = true
		p := filepath.Join(root, ".env."+cand)
		if _, err := os.Stat(p); err == nil {
			return readDotenv(p)
		}
	}
	return model.VarMap{}, nil
}

// FolderBoundary is the top folder whose _folder.json applies to a run of
// path: the requests folder (plainwire/ or legacy api/ under root) when path
// is inside it, else root. Nothing above it is read.
func FolderBoundary(path, root string) string {
	abs, err := filepath.Abs(path)
	if err != nil {
		return root
	}
	req := DefaultRequestsDir(root)
	if rel, err := filepath.Rel(req, abs); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return req
	}
	return root
}
