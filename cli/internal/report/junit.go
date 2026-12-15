package report

import (
	"encoding/xml"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

// JUnit layout: a single <testsuite name="plainwire"> holding every case, in
// run order. The folder is carried in each testcase's classname (or "api" for
// top-level requests), which CI viewers already use for grouping.

type junitFailure struct {
	Message string `xml:"message,attr"`
	Type    string `xml:"type,attr"`
	Text    string `xml:",chardata"`
}

type junitCase struct {
	ClassName string        `xml:"classname,attr"`
	Name      string        `xml:"name,attr"`
	Time      string        `xml:"time,attr"`
	Failure   *junitFailure `xml:"failure,omitempty"`
	Skipped   *junitSkipped `xml:"skipped,omitempty"`
	SystemErr string        `xml:"system-err,omitempty"`
}

type junitSkipped struct {
	Message string `xml:"message,attr"`
}

type junitSuite struct {
	Name     string      `xml:"name,attr"`
	Tests    int         `xml:"tests,attr"`
	Failures int         `xml:"failures,attr"`
	Errors   int         `xml:"errors,attr"`
	Skipped  int         `xml:"skipped,attr,omitempty"`
	Time     string      `xml:"time,attr"`
	Cases    []junitCase `xml:"testcase"`
}

type junitSuites struct {
	XMLName  xml.Name     `xml:"testsuites"`
	Name     string       `xml:"name,attr"`
	Tests    int          `xml:"tests,attr"`
	Failures int          `xml:"failures,attr"`
	Errors   int          `xml:"errors,attr"`
	Time     string       `xml:"time,attr"`
	Suites   []junitSuite `xml:"testsuite"`
}

func writeJUnit(w io.Writer, s runner.Summary, m Meta) error {
	_ = m // Meta has no standard JUnit slot; kept for API symmetry.
	suite := junitSuite{Name: "plainwire", Tests: len(s.Results), Failures: s.Failed, Skipped: s.Skipped, Time: secs(s.Duration)}
	for _, r := range s.Results {
		cls := r.Folder
		if cls == "" {
			cls = "api"
		}
		c := junitCase{ClassName: xmlSafe(cls), Name: xmlSafe(junitName(r)), Time: secs(r.Duration), SystemErr: xmlSafe(r.Warning)}
		if r.Skipped {
			c.Skipped = &junitSkipped{Message: xmlSafe(r.Reason)}
		} else if !r.Passed {
			msg, typ := r.Reason, "error"
			if msg == "" {
				msg = "failed"
			}
			text := r.Method + " " + r.URL + " -> "
			if r.Sent {
				typ = "status"
				if r.Expected == "2xx" && r.Status >= 200 && r.Status < 300 || r.Expected == fmt.Sprint(r.Status) {
					typ = "assertion"
				}
				text += fmt.Sprint(r.Status)
			} else {
				text += "not sent"
			}
			for _, ch := range r.Assertions {
				if !ch.Passed {
					text += "\n" + ch.Label + ": expected " + ch.Expected + ", received " + ch.Received
				}
			}
			c.Failure = &junitFailure{Message: xmlSafe(msg), Type: typ, Text: xmlSafe(text)}
		}
		suite.Cases = append(suite.Cases, c)
	}
	doc := junitSuites{Name: "plainwire", Tests: suite.Tests, Failures: suite.Failures, Time: suite.Time, Suites: []junitSuite{suite}}
	if _, err := io.WriteString(w, xml.Header); err != nil {
		return err
	}
	enc := xml.NewEncoder(w)
	enc.Indent("", "  ")
	if err := enc.Encode(doc); err != nil {
		return err
	}
	_, err := io.WriteString(w, "\n")
	return err
}

func secs(d time.Duration) string { return fmt.Sprintf("%.3f", d.Seconds()) }

// xmlSafe drops characters that are not allowed in XML 1.0 (most C0 controls,
// surrogates, U+FFFE/U+FFFF). Escaping of <, & and quotes is left to encoding/xml.
func xmlSafe(s string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case r == 0x9 || r == 0xA || r == 0xD:
			return r
		case r >= 0x20 && r <= 0xD7FF, r >= 0xE000 && r <= 0xFFFD, r >= 0x10000 && r <= 0x10FFFF:
			return r
		}
		return -1
	}, s)
}

func junitName(r runner.Result) string {
	if r.Iteration > 0 {
		return r.Label + " [iteration " + itoa(r.Iteration) + "]"
	}
	return r.Label
}
