package app

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/mcp"
	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

// mcpCmd serves MCP over stdio. stdout carries protocol messages only.
func mcpCmd(args []string, env Env) int {
	fs := flag.NewFlagSet("plainwire mcp", flag.ContinueOnError)
	fs.SetOutput(env.Stderr)
	var workspace, folder, envName string
	var allow multi
	var timeout time.Duration
	fs.StringVar(&workspace, "workspace", "", "workspace `dir` (default: current directory)")
	fs.StringVar(&folder, "requests-folder", "", "requests folder relative to the workspace (default: plainwire/, or legacy api/)")
	fs.StringVar(&envName, "env", "", "default environment `name`")
	fs.Var(&allow, "allow-host", "also allow this `origin` (repeatable); loopback is always allowed. Also read: <workspace>/.plainwire/mcp.json \"allowedHosts\"")
	fs.DurationVar(&timeout, "timeout", 30*time.Second, "per-request `timeout`")
	fs.Usage = func() {
		fmt.Fprint(fs.Output(), `Usage: plainwire mcp [flags]

Model Context Protocol server on stdin/stdout (newline-delimited JSON-RPC).
Tools: list_requests, get_environments, run_request, run_collection.
Only localhost, 127.0.0.1, [::1] and allowlisted origins are contacted, on
every hop. Secret values are masked in every result. Scripts are not run.

Flags:
`)
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return ExitOK
		}
		return ExitUsage
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(env.Stderr, "plainwire mcp: unexpected argument %q\n", fs.Arg(0))
		return ExitUsage
	}
	if _, err := runner.NewStrictHostPolicy(allow); err != nil {
		fmt.Fprintf(env.Stderr, "plainwire mcp: %v\n", err)
		return ExitUsage
	}
	cwd, err := env.Getwd()
	if err != nil {
		fmt.Fprintf(env.Stderr, "plainwire mcp: %v\n", err)
		return ExitUsage
	}
	root := cwd
	if workspace != "" {
		root = workspace
		if !filepath.IsAbs(root) {
			root = filepath.Join(cwd, root)
		}
	}
	if st, err := os.Stat(root); err != nil || !st.IsDir() {
		fmt.Fprintf(env.Stderr, "plainwire mcp: workspace not found: %s\n", root)
		return ExitUsage
	}
	apiDir := DefaultRequestsDir(root)
	if folder != "" {
		cand := filepath.Join(root, folder)
		rel, rerr := filepath.Rel(root, cand)
		if filepath.IsAbs(folder) || rerr != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			fmt.Fprintf(env.Stderr, "plainwire mcp: --requests-folder must be a folder inside the workspace\n")
			return ExitUsage
		}
		apiDir = cand
	}
	t := mcp.NewTools(mcp.Config{Root: root, APIDir: apiDir, Env: envName, AllowHosts: allow, Timeout: timeout, Version: Version})
	in := env.Stdin
	if in == nil {
		in = os.Stdin
	}
	if err := t.Serve(context.Background(), in, env.Stdout); err != nil {
		fmt.Fprintf(env.Stderr, "plainwire mcp: %v\n", err)
		return ExitFailed
	}
	return ExitOK
}
