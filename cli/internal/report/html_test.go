package report

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/assert"
	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

func TestHTMLReportEscapedStatic(t *testing.T) {
	s := runner.Summary{Results: []runner.Result{
		{Iteration: 1, Label: "<img src=x onerror=alert(1)>", Method: "GET", URL: "https://h/?q=<b>", Status: 200, Expected: "2xx", Passed: true, Sent: true, Duration: 12 * time.Millisecond},
		{Iteration: 2, Label: "b", Method: "POST", URL: "https://h/b", Status: 500, Expected: "201", Sent: true, Duration: 40 * time.Millisecond, Reason: `expected "201"`, Warning: "TLS OFF",
			Assertions: []assert.Check{{Label: "json $.a equals", Expected: "1", Received: "****"}}},
	}, Passed: 1, Failed: 1, Duration: 1234 * time.Millisecond}
	var b bytes.Buffer
	if err := HTML(&b, s, Meta{Version: "t", Path: "/home/x/api", Environment: "dev", Iterations: 2, Parallel: 2, DataFile: "users&co.csv", GeneratedAt: time.Unix(0, 0)}); err != nil {
		t.Fatal(err)
	}
	h := b.String()
	for _, bad := range []string{"<script", "<img", "/home/x"} {
		if strings.Contains(strings.ToLower(h), bad) {
			t.Fatalf("report contains %q", bad)
		}
	}
	for _, want := range []string{"&lt;img src=x onerror=alert(1)&gt;", "default-src 'none'; style-src 'unsafe-inline'", "2 iterations &middot; 2 in parallel &middot; data users&amp;co.csv",
		"<th>#</th>", "<b>12 ms</b>p50", "<b>40 ms</b>p95", "<title>api - Plainwire run report</title>", "expected 1, got ****", "&#9888; TLS OFF"} {
		if !strings.Contains(h, want) {
			t.Fatalf("missing %q in\n%s", want, h)
		}
	}
}
