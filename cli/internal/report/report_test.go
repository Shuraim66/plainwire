package report

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"strings"
	"testing"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/assert"
	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

func sample() runner.Summary {
	return runner.Summary{
		Results: []runner.Result{
			{Label: "users/list", Name: "list", Folder: "users", Method: "GET", URL: "https://api.example.com/users",
				Status: 200, Expected: "2xx", Passed: true, Sent: true, Duration: 42 * time.Millisecond,
				RequestHeaders:  []runner.Header{{Name: "Authorization", Value: "Bearer ****"}},
				ResponseHeaders: []runner.Header{{Name: "Content-Type", Value: "application/json"}},
				ContentType:     "application/json", Size: 123, Redirects: 1},
			{Label: "create", Name: "create", Method: "POST", URL: "https://api.example.com/x",
				Status: 500, Expected: "201", Sent: true, Duration: 8 * time.Millisecond,
				Reason: "expected 201, got 500", Size: 5, Truncated: true},
			{Label: "broken", Name: "broken", Method: "?", Expected: "-", Reason: "unresolved: {{host}} (not sent)"},
		},
		Passed: 1, Failed: 2, Duration: 120 * time.Millisecond,
	}
}

var meta = Meta{Version: "1.2.3", Path: "requests", Environment: "dev"}

func TestTable(t *testing.T) {
	var b bytes.Buffer
	if err := Table(&b, sample(), false); err != nil {
		t.Fatal(err)
	}
	out := b.String()
	for _, want := range []string{"NAME", "METHOD", "STATUS", "TIME", "RESULT", "REASON",
		"users/list", "200", "42ms", "PASS", "FAIL", "expected 201, got 500",
		"1 passed, 2 failed, 3 total in 120ms"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}
	for _, line := range strings.Split(out, "\n") {
		if strings.HasPrefix(line, "broken") {
			f := strings.Fields(line)
			if f[1] != "?" || f[2] != "-" || f[3] != "-" || f[4] != "FAIL" {
				t.Errorf("unsent row wrong: %q", line)
			}
		}
	}
	if strings.Contains(out, ">") {
		t.Errorf("non-verbose output has detail lines:\n%s", out)
	}
}

func TestTableVerbose(t *testing.T) {
	var b bytes.Buffer
	if err := Table(&b, sample(), true); err != nil {
		t.Fatal(err)
	}
	out := b.String()
	for _, want := range []string{
		"> GET https://api.example.com/users",
		"> Authorization: Bearer ****",
		"< 200 application/json, 123 bytes (redirects: 1)",
		"< Content-Type: application/json",
		"< 500 5 bytes (truncated)",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in:\n%s", want, out)
		}
	}
}

func TestJSON(t *testing.T) {
	var b bytes.Buffer
	if err := JSON(&b, sample(), meta); err != nil {
		t.Fatal(err)
	}
	var got struct {
		Tool, Version, Path, Environment string
		Summary                          struct{ Total, Passed, Failed, DurationMs int }
		Results                          []map[string]any
	}
	if err := json.Unmarshal(b.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Tool != "plainwire" || got.Version != "1.2.3" || got.Path != "requests" || got.Environment != "dev" {
		t.Errorf("meta: %+v", got)
	}
	if got.Summary.Total != 3 || got.Summary.Passed != 1 || got.Summary.Failed != 2 || got.Summary.DurationMs != 120 {
		t.Errorf("summary: %+v", got.Summary)
	}
	if len(got.Results) != 3 || got.Results[0]["durationMs"] != float64(42) || got.Results[0]["label"] != "users/list" {
		t.Errorf("results: %v", got.Results)
	}
	// Deterministic: same input, same bytes.
	var b2 bytes.Buffer
	_ = JSON(&b2, sample(), meta)
	if !bytes.Equal(b.Bytes(), b2.Bytes()) {
		t.Error("JSON output not deterministic")
	}
	if i, j := strings.Index(b.String(), `"tool"`), strings.Index(b.String(), `"results"`); i < 0 || i > j {
		t.Error("field order wrong")
	}
}

type xSuites struct {
	XMLName  xml.Name `xml:"testsuites"`
	Tests    int      `xml:"tests,attr"`
	Failures int      `xml:"failures,attr"`
	Suites   []struct {
		Tests    int `xml:"tests,attr"`
		Failures int `xml:"failures,attr"`
		Cases    []struct {
			ClassName string `xml:"classname,attr"`
			Name      string `xml:"name,attr"`
			Time      string `xml:"time,attr"`
			Failure   *struct {
				Message string `xml:"message,attr"`
				Type    string `xml:"type,attr"`
				Text    string `xml:",chardata"`
			} `xml:"failure"`
		} `xml:"testcase"`
	} `xml:"testsuite"`
}

func parseJUnit(t *testing.T, s runner.Summary) (xSuites, string) {
	t.Helper()
	var b bytes.Buffer
	if err := JUnit(&b, s, meta); err != nil {
		t.Fatal(err)
	}
	var x xSuites
	if err := xml.Unmarshal(b.Bytes(), &x); err != nil {
		t.Fatalf("invalid XML: %v\n%s", err, b.String())
	}
	return x, b.String()
}

func TestJUnit(t *testing.T) {
	x, raw := parseJUnit(t, sample())
	if !strings.HasPrefix(raw, "<?xml") {
		t.Error("missing XML header")
	}
	if x.Tests != 3 || x.Failures != 2 || len(x.Suites) != 1 || len(x.Suites[0].Cases) != 3 {
		t.Fatalf("counts: %+v", x)
	}
	c := x.Suites[0].Cases
	if c[0].ClassName != "users" || c[0].Time != "0.042" || c[0].Failure != nil {
		t.Errorf("case0: %+v", c[0])
	}
	if c[1].ClassName != "api" || c[1].Failure == nil || c[1].Failure.Type != "status" ||
		c[1].Failure.Text != "POST https://api.example.com/x -> 500" {
		t.Errorf("case1: %+v", c[1])
	}
	if c[2].Failure == nil || c[2].Failure.Type != "error" {
		t.Errorf("case2: %+v", c[2])
	}
}

func TestHostileNames(t *testing.T) {
	hostile := "a<b>&\"c'\x00\x01\x1b[31m￾]]>"
	s := runner.Summary{Results: []runner.Result{{Label: hostile, Folder: hostile, Method: "GET",
		URL: "http://x/?a=1&b=<2>", Reason: hostile}}, Failed: 1}
	x, _ := parseJUnit(t, s)
	got := x.Suites[0].Cases[0]
	want := "a<b>&\"c'[31m]]>"
	if got.Name != want || got.ClassName != want || got.Failure.Message != want {
		t.Errorf("got %+v", got)
	}
	var b bytes.Buffer
	if err := JSON(&b, s, meta); err != nil || !json.Valid(b.Bytes()) {
		t.Errorf("JSON invalid: %v", err)
	}
	b.Reset()
	_ = Table(&b, s, true)
	if strings.ContainsAny(b.String(), "\x00\x01\x1b") {
		t.Errorf("control chars leaked into table: %q", b.String())
	}
}

// The runner redacts; reporters must only print what is in Result. The secret
// below is never put into Result, so it must not appear in any output.
func TestSecretNotInvented(t *testing.T) {
	const secret = "s3cr3t-value"
	s := sample()
	for _, r := range s.Results {
		for _, h := range r.RequestHeaders {
			if strings.Contains(h.Value, secret) {
				t.Fatal("fixture leaked secret")
			}
		}
	}
	var all bytes.Buffer
	_ = Table(&all, s, true)
	_ = JSON(&all, s, Meta{Version: "1"})
	_ = JUnit(&all, s, Meta{Version: "1"})
	if strings.Contains(all.String(), secret) {
		t.Error("reporter output contains secret")
	}
	if !strings.Contains(all.String(), "Bearer ****") {
		t.Error("masked header value not printed")
	}
}

func TestAssertionFailures(t *testing.T) {
	checks := []assert.Check{
		{Label: "json $.id equals", Passed: false, Expected: "42", Received: "41"},
		{Label: "header x-api-key exists", Passed: true, Expected: "<masked>", Received: "<masked>"},
	}
	s := runner.Summary{Results: []runner.Result{{Label: "a", Method: "GET", URL: "http://x/", Status: 200, Expected: "2xx", Sent: true,
		Reason: "json $.id equals: expected 42, received 41", Assertions: checks}}, Failed: 1}
	var b bytes.Buffer
	_ = Table(&b, s, false)
	if !strings.Contains(b.String(), "1 of 2 checks failed") || !strings.Contains(b.String(), "    x json $.id equals: expected 42, received 41") {
		t.Errorf("table:\n%s", b.String())
	}
	b.Reset()
	_ = JSON(&b, s, meta)
	var got struct {
		Results []struct{ Assertions []assert.Check }
	}
	if err := json.Unmarshal(b.Bytes(), &got); err != nil || len(got.Results[0].Assertions) != 2 || got.Results[0].Assertions[0] != checks[0] {
		t.Errorf("json: %v %s", err, b.String())
	}
	x, _ := parseJUnit(t, s)
	f := x.Suites[0].Cases[0].Failure
	if f == nil || f.Type != "assertion" || !strings.Contains(f.Text, "json $.id equals: expected 42, received 41") {
		t.Errorf("junit: %+v", f)
	}
	// No assertions: the JSON key is omitted.
	b.Reset()
	_ = JSON(&b, sample(), meta)
	if strings.Contains(b.String(), `"assertions"`) {
		t.Error("assertions key should be omitted when empty")
	}
}
