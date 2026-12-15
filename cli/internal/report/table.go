package report

import (
	"bytes"
	"fmt"
	"io"
	"strings"
	"text/tabwriter"

	"github.com/Shuraim66/plainwire/cli/internal/assert"
	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

// writeTable prints one aligned row per result and a summary line. Every value
// comes straight from the (already redacted) Result; nothing is invented.
func writeTable(w io.Writer, s runner.Summary, verbose bool) error {
	// Align all rows together first, then interleave verbose blocks, so the
	// columns line up across the whole table and long URLs do not widen it.
	var buf bytes.Buffer
	tw := tabwriter.NewWriter(&buf, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "NAME\tMETHOD\tSTATUS\tTIME\tRESULT\tREASON")
	for _, r := range s.Results {
		status, tm := "-", "-"
		if r.Sent {
			status = fmt.Sprint(r.Status)
			tm = fmt.Sprintf("%dms", r.Duration.Milliseconds())
		}
		res := "FAIL"
		if r.Skipped {
			res = "SKIP"
		} else if r.Passed {
			res = "PASS"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n", cell(iterLabel(r)), cell(r.Method), status, tm, res, cell(tableReason(r)))
	}
	if err := tw.Flush(); err != nil {
		return err
	}
	lines := strings.SplitAfter(buf.String(), "\n")
	if _, err := io.WriteString(w, lines[0]); err != nil {
		return err
	}
	for i, r := range s.Results {
		if _, err := io.WriteString(w, lines[i+1]); err != nil {
			return err
		}
		if err := writeChecks(w, r); err != nil {
			return err
		}
		if verbose {
			if err := writeVerbose(w, r); err != nil {
				return err
			}
		}
	}
	skipped := ""
	if s.Skipped > 0 {
		skipped = fmt.Sprintf(", %d skipped", s.Skipped)
	}
	_, err := fmt.Fprintf(w, "%d passed, %d failed%s, %d total in %dms\n", s.Passed, s.Failed, skipped, len(s.Results), s.Duration.Milliseconds())
	return err
}

func writeVerbose(w io.Writer, r runner.Result) error {
	var b strings.Builder
	if r.URL != "" {
		fmt.Fprintf(&b, "    > %s %s\n", cell(r.Method), cell(r.URL))
	}
	for _, h := range r.RequestHeaders {
		fmt.Fprintf(&b, "    > %s: %s\n", cell(h.Name), cell(h.Value))
	}
	if r.Sent {
		fmt.Fprintf(&b, "    < %d", r.Status)
		if r.ContentType != "" {
			fmt.Fprintf(&b, " %s,", cell(r.ContentType))
		}
		fmt.Fprintf(&b, " %d bytes", r.Size)
		if r.Truncated {
			b.WriteString(" (truncated)")
		}
		if r.Redirects > 0 {
			fmt.Fprintf(&b, " (redirects: %d)", r.Redirects)
		}
		b.WriteString("\n")
		for _, h := range r.ResponseHeaders {
			fmt.Fprintf(&b, "    < %s: %s\n", cell(h.Name), cell(h.Value))
		}
	}
	_, err := io.WriteString(w, b.String())
	return err
}

// cell flattens control characters (tabs, newlines, ESC) so a hostile value
// cannot break the layout or inject terminal escape sequences.
func cell(s string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || (r >= 0x80 && r < 0xa0) {
			return ' '
		}
		return r
	}, s)
}

// tableReason keeps the REASON column short: failing assertion details move
// to their own lines under the row (see writeChecks).
func tableReason(r runner.Result) string {
	out := tableReasonOnly(r)
	if r.Warning != "" {
		if out != "" {
			return "WARNING: TLS verification OFF; " + out
		}
		return "WARNING: TLS verification OFF"
	}
	return out
}

func tableReasonOnly(r runner.Result) string {
	msg := assert.FailingMessage(r.Assertions)
	if msg == "" {
		return r.Reason
	}
	reason := strings.TrimSuffix(strings.TrimSuffix(r.Reason, msg), "; ")
	failed := 0
	for _, c := range r.Assertions {
		if !c.Passed {
			failed++
		}
	}
	summary := fmt.Sprintf("%d of %d checks failed", failed, len(r.Assertions))
	if reason == "" {
		return summary
	}
	return reason + "; " + summary
}

// writeChecks prints one line per failing check with expected vs received.
func writeChecks(w io.Writer, r runner.Result) error {
	var b strings.Builder
	for _, c := range r.Assertions {
		if !c.Passed {
			fmt.Fprintf(&b, "    x %s: expected %s, received %s\n", cell(c.Label), cell(c.Expected), cell(c.Received))
		}
	}
	_, err := io.WriteString(w, b.String())
	return err
}
