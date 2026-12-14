// Package assert evaluates expect.assertions and expect.maxTimeMs. It is a
// port of src/assert/evaluate.ts and is golden-tested against
// test/fixtures/parity/assertions.json (shared with the extension).
package assert

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/Shuraim66/plainwire/cli/internal/model"
)

// Response is what the evaluator needs from a response.
type Response struct {
	Status  int
	Headers [][2]string // in order, original case
	Body    string
	TimeMs  float64
	Error   string // transport error, if any
}

// Check is one evaluated check.
type Check struct {
	Label    string `json:"label"`
	Passed   bool   `json:"passed"`
	Expected string `json:"expected"`
	Received string `json:"received"`
}

// Result of evaluating a request's expectations.
type Result struct {
	Passed       bool
	StatusPassed bool
	Checks       []Check
}

// Mask replaces values of secret-looking fields.
const Mask = "<masked>"

var sensitive = regexp.MustCompile(`(?i)authorization|cookie|token|secret|password|passwd|api[-_]?key|session`)

const maxReceived = 120

func trunc(s string) string {
	u := utf16.Encode([]rune(s))
	if len(u) <= maxReceived {
		return s
	}
	return string(utf16.Decode(u[:maxReceived])) + "..."
}

// StatusPasses: expect.status when set, else any 2xx; a transport error fails.
func StatusPasses(req *model.Request, res Response) bool {
	if res.Error != "" {
		return false
	}
	if req.ExpectSet {
		return res.Status == req.Expect
	}
	return res.Status >= 200 && res.Status < 300
}

func label(a model.Assertion) string {
	switch a.Source {
	case "json":
		return "json " + a.Path + " " + a.Op
	case "header":
		return "header " + strings.ToLower(a.Name) + " " + a.Op
	}
	return "body " + a.Op
}

func expectedText(a model.Assertion, value any) string {
	switch a.Op {
	case "exists":
		return "exists"
	case "notExists":
		return "absent"
	case "type":
		s, _ := value.(string)
		return s
	}
	return model.CompactJSON(value)
}

func isMasked(a model.Assertion) bool {
	switch a.Source {
	case "header":
		return sensitive.MatchString(a.Name)
	case "json":
		segs, _ := model.ParseJSONPath(a.Path)
		if len(segs) == 0 {
			return false
		}
		last, ok := segs[len(segs)-1].(string)
		return ok && sensitive.MatchString(last)
	}
	return false
}

func walk(root any, segs []any) (any, bool) {
	cur := root
	for _, s := range segs {
		switch k := s.(type) {
		case float64:
			arr, ok := cur.([]any)
			if !ok || k >= float64(len(arr)) {
				return nil, false
			}
			cur = arr[int(k)]
		case string:
			o, ok := cur.(*model.Object)
			if !ok {
				return nil, false
			}
			v, found := o.Get(k)
			if !found {
				return nil, false
			}
			cur = v
		}
	}
	return cur, true
}

type jsonBody struct {
	done  bool
	ok    bool
	value any
}

func presence(op string, found bool) (bool, string) {
	rec := "missing"
	if found {
		rec = "present"
	}
	if op == "exists" {
		return found, rec
	}
	return !found, rec
}

func evalOne(a model.Assertion, value any, res Response, jb *jsonBody) (bool, string) {
	switch a.Source {
	case "body":
		received := "body (" + strconv.Itoa(len(res.Body)) + " bytes)"
		has := strings.Contains(res.Body, jsString(value))
		if a.Op == "contains" {
			return has, received
		}
		return !has, received
	case "header":
		want := strings.ToLower(a.Name)
		var vals []string
		for _, h := range res.Headers {
			if strings.ToLower(h[0]) == want {
				vals = append(vals, h[1])
			}
		}
		if a.Op == "exists" || a.Op == "notExists" {
			return presence(a.Op, len(vals) > 0)
		}
		if len(vals) == 0 {
			return false, "missing"
		}
		joined := strings.Join(vals, ", ")
		var passed bool
		if a.Op == "equals" {
			s, isStr := value.(string)
			passed = isStr && joined == s
		} else {
			passed = strings.Contains(joined, jsString(value))
		}
		return passed, trunc(model.CompactJSON(joined))
	}
	if !jb.done {
		jb.done = true
		if v, err := model.DecodeOrdered([]byte(res.Body)); err == nil {
			jb.ok, jb.value = true, v
		}
	}
	if !jb.ok {
		return false, "invalid JSON body"
	}
	segs, _ := model.ParseJSONPath(a.Path)
	actual, found := walk(jb.value, segs)
	if a.Op == "exists" || a.Op == "notExists" {
		return presence(a.Op, found)
	}
	if !found {
		return false, "missing"
	}
	if a.Op == "type" {
		t := model.JSONType(actual)
		s, _ := value.(string)
		return t == s, t
	}
	received := trunc(model.CompactJSON(actual))
	switch a.Op {
	case "equals":
		return model.DeepEqual(actual, value), received
	case "notEquals":
		return !model.DeepEqual(actual, value), received
	case "contains":
		switch x := actual.(type) {
		case string:
			s, isStr := value.(string)
			return isStr && strings.Contains(x, s), received
		case []any:
			for _, el := range x {
				if model.DeepEqual(el, value) {
					return true, received
				}
			}
			return false, received
		}
	}
	return false, received
}

// jsString mirrors String(v) for assertion values (header/body values are strings).
func jsString(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return model.CompactJSON(v)
}

// Evaluate runs every assertion and the time check. redact runs over every
// expected/received string; nil means identity.
func Evaluate(req *model.Request, res Response, maps []model.VarMap, redact func(string) string) Result {
	if redact == nil {
		redact = func(s string) string { return s }
	}
	if !utf8.ValidString(res.Body) {
		res.Body = strings.ToValidUTF8(res.Body, "�")
	}
	var checks []Check
	jb := &jsonBody{}
	for _, a := range req.Assertions {
		value := a.Value
		unresolved := false
		if s, ok := value.(string); ok {
			out, missing := model.Substitute(s, maps)
			if len(missing) > 0 {
				unresolved = true
			} else {
				value = out
			}
		}
		expected := expectedText(a, value)
		var passed bool
		var received string
		switch {
		case res.Error != "":
			received = "no response"
		case unresolved:
			received = "unresolved variable"
		default:
			passed, received = evalOne(a, value, res, jb)
		}
		if isMasked(a) {
			expected, received = Mask, Mask
		}
		checks = append(checks, Check{Label: label(a), Passed: passed, Expected: redact(expected), Received: redact(received)})
	}
	if req.MaxTimeMs > 0 {
		passed := res.Error == "" && res.TimeMs <= float64(req.MaxTimeMs)
		received := "no response"
		if res.Error == "" {
			received = strconv.FormatInt(int64(math.Floor(res.TimeMs+0.5)), 10) + " ms"
		}
		checks = append(checks, Check{Label: "time maxTimeMs", Passed: passed, Expected: "<= " + strconv.Itoa(req.MaxTimeMs) + " ms", Received: received})
	}
	statusPassed := StatusPasses(req, res)
	all := statusPassed
	for _, c := range checks {
		all = all && c.Passed
	}
	return Result{Passed: all, StatusPassed: statusPassed, Checks: checks}
}

// FailingMessage is "label: expected e, received r" per failing check, joined by "; ".
func FailingMessage(checks []Check) string {
	var parts []string
	for _, c := range checks {
		if !c.Passed {
			parts = append(parts, c.Label+": expected "+c.Expected+", received "+c.Received)
		}
	}
	return strings.Join(parts, "; ")
}
