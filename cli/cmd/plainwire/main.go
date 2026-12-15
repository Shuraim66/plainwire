// Command plainwire runs Plainwire request files from the command line.
package main

import (
	"os"

	"github.com/Shuraim66/plainwire/cli/internal/app"
	"golang.org/x/term"
)

func main() {
	isTTY := func() bool { return term.IsTerminal(int(os.Stdin.Fd())) && term.IsTerminal(int(os.Stderr.Fd())) }
	os.Exit(app.Main(os.Args[1:], app.Env{Stdout: os.Stdout, Stderr: os.Stderr, Stdin: os.Stdin, IsTTY: isTTY}))
}
