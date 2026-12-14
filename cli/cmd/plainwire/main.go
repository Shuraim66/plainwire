// Command plainwire runs Plainwire request files from the command line.
package main

import (
	"os"

	"github.com/Shuraim66/plainwire/cli/internal/app"
)

func main() {
	os.Exit(app.Main(os.Args[1:], app.Env{Stdout: os.Stdout, Stderr: os.Stderr}))
}
