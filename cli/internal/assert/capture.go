package assert

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/Shuraim66/plainwire/cli/internal/model"
)

// captureSensitive mirrors CAPTURE_SENSITIVE in src/assert/capture.ts.
var captureSensitive = regexp.MustCompile(`(?i)authorization|cookie|token|secret|password|passwd|api[-_]?key|session|credential|bearer|jwt`)

// CaptureResult mirrors CaptureResult in src/assert/capture.ts.
type CaptureResult struct {
	Vars    model.VarMap
	Secrets []string
	Checks  []Check
	Passed  bool
}

// CaptureIsSecret: marked secret, or the variable, JSON key or header name looks secret.
func CaptureIsSecret(c model.Capture) bool {
	if c.Secret || captureSensitive.MatchString(c.Var) {
		return true
	}
	switch c.Source {
	case "header":
		return captureSensitive.MatchString(c.Name)
	case "json":
		segs, ok := model.ParseJSONPath(c.Path)
		if ok && len(segs) > 0 {
			if last, isStr := segs[len(segs)-1].(string); isStr {
				return captureSensitive.MatchString(last)
			}
		}
	}
	return false
}

func captureLabel(c model.Capture) string {
	from := "status"
	switch c.Source {
	case "json":
		from = "json " + c.Path
	case "header":
		from = "header " + strings.ToLower(c.Name)
	}
	return "capture {{" + c.Var + "}} from " + from
}

// CaptureText: strings as-is, everything else compact JSON (like captureText).
func CaptureText(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return model.CompactJSON(v)
}

// EvaluateCaptures mirrors evaluateCaptures in src/assert/capture.ts.
// Golden-tested against test/fixtures/parity/captures.json.
func EvaluateCaptures(caps []model.Capture, res Response) CaptureResult {
	out := CaptureResult{Vars: model.VarMap{}, Passed: true}
	jb := &jsonBody{}
	for _, c := range caps {
		secret := CaptureIsSecret(c)
		var value string
		have := false
		miss := ""
		switch {
		case res.Error != "":
			miss = "no response"
		case c.Source == "status":
			value, have = strconv.Itoa(res.Status), true
		case c.Source == "header":
			want := strings.ToLower(strings.TrimSpace(c.Name))
			for _, h := range res.Headers {
				if strings.ToLower(h[0]) == want {
					value, have = h[1], true
					break
				}
			}
			if !have {
				miss = "header missing"
			}
		default:
			if !jb.done {
				jb.done = true
				if v, err := model.DecodeOrdered([]byte(res.Body)); err == nil {
					jb.ok, jb.value = true, v
				}
			}
			segs, validPath := model.ParseJSONPath(c.Path)
			switch {
			case !jb.ok:
				miss = "body is not JSON"
			case !validPath:
				miss = "invalid path"
			default:
				if v, found := walk(jb.value, segs); found {
					value, have = CaptureText(v), true
				} else {
					miss = "missing"
				}
			}
		}
		ch := Check{Label: captureLabel(c), Passed: have, Expected: "a value", Received: miss}
		if have {
			out.Vars[c.Var] = value
			if secret && value != "" {
				out.Secrets = append(out.Secrets, value)
			}
			if secret {
				ch.Received = Mask
			} else {
				ch.Received = trunc(value)
			}
		} else {
			out.Passed = false
		}
		out.Checks = append(out.Checks, ch)
	}
	return out
}
