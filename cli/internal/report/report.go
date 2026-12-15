// Package report renders run results. Inputs are already redacted by the
// runner; reporters must not add any variable or header values of their own.
package report

import (
	"io"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

// Meta describes the run for machine-readable reporters.
type Meta struct {
	Version     string
	Path        string
	Environment string
	// Iterations / Parallel are 1 for a plain run. DataFile is the data file base name.
	Iterations int
	Parallel   int
	DataFile   string
	// GeneratedAt is shown in the HTML report (zero: now).
	GeneratedAt time.Time
}

// Table writes the human-readable table (name, method, status, time, result, reason).
// verbose adds masked request/response header summaries under each row.
func Table(w io.Writer, s runner.Summary, verbose bool) error { return writeTable(w, s, verbose) }

// JSON writes a machine-readable report.
func JSON(w io.Writer, s runner.Summary, m Meta) error { return writeJSON(w, s, m) }

// JUnit writes JUnit XML.
func JUnit(w io.Writer, s runner.Summary, m Meta) error { return writeJUnit(w, s, m) }

// HTML writes a standalone HTML report (no scripts, everything escaped).
func HTML(w io.Writer, s runner.Summary, m Meta) error { return writeHTML(w, s, m) }

// iterLabel prefixes a label with "#n " for iterated runs.
func iterLabel(r runner.Result) string {
	if r.Iteration > 0 {
		return "#" + itoa(r.Iteration) + " " + r.Label
	}
	return r.Label
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}
