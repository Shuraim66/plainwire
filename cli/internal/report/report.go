// Package report renders run results. Inputs are already redacted by the
// runner; reporters must not add any variable or header values of their own.
package report

import (
	"io"

	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

// Meta describes the run for machine-readable reporters.
type Meta struct {
	Version     string
	Path        string
	Environment string
}

// Table writes the human-readable table (name, method, status, time, result, reason).
// verbose adds masked request/response header summaries under each row.
func Table(w io.Writer, s runner.Summary, verbose bool) error { return writeTable(w, s, verbose) }

// JSON writes a machine-readable report.
func JSON(w io.Writer, s runner.Summary, m Meta) error { return writeJSON(w, s, m) }

// JUnit writes JUnit XML.
func JUnit(w io.Writer, s runner.Summary, m Meta) error { return writeJUnit(w, s, m) }
