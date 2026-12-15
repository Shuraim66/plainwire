package report

import (
	"encoding/json"
	"io"

	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

type jsonSummary struct {
	Total      int   `json:"total"`
	Passed     int   `json:"passed"`
	Failed     int   `json:"failed"`
	Skipped    int   `json:"skipped,omitempty"`
	DurationMs int64 `json:"durationMs"`
}

// jsonResult is the Result's own JSON fields (in struct order) plus durationMs.
type jsonResult struct {
	runner.Result
	DurationMs int64 `json:"durationMs"`
}

type jsonReport struct {
	Tool        string       `json:"tool"`
	Version     string       `json:"version"`
	Path        string       `json:"path"`
	Environment string       `json:"environment"`
	Iterations  int          `json:"iterations,omitempty"`
	Parallel    int          `json:"parallel,omitempty"`
	DataFile    string       `json:"dataFile,omitempty"`
	Summary     jsonSummary  `json:"summary"`
	Results     []jsonResult `json:"results"`
}

// writeJSON emits a deterministic, indented report (struct field order).
func writeJSON(w io.Writer, s runner.Summary, m Meta) error {
	rep := jsonReport{
		Tool: "plainwire", Version: m.Version, Path: m.Path, Environment: m.Environment, DataFile: m.DataFile,
		Summary: jsonSummary{Total: len(s.Results), Passed: s.Passed, Failed: s.Failed, Skipped: s.Skipped, DurationMs: s.Duration.Milliseconds()},
		Results: make([]jsonResult, 0, len(s.Results)),
	}
	if m.Iterations > 1 || m.Parallel > 1 || m.DataFile != "" {
		rep.Iterations, rep.Parallel = m.Iterations, m.Parallel
	}
	for _, r := range s.Results {
		rep.Results = append(rep.Results, jsonResult{Result: r, DurationMs: r.Duration.Milliseconds()})
	}
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(rep)
}
