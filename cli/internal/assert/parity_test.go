package assert

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/Shuraim66/plainwire/cli/internal/model"
)

// Golden cases shared with the extension (src/assert/evaluate.ts).
const parityFile = "../../../test/fixtures/parity/assertions.json"

func loadParity(t *testing.T) *model.Object {
	t.Helper()
	data, err := os.ReadFile(filepath.FromSlash(parityFile))
	if err != nil {
		t.Fatalf("parity fixture: %v", err)
	}
	v, err := model.DecodeOrdered(data)
	if err != nil {
		t.Fatal(err)
	}
	return v.(*model.Object)
}

func get(v any, k string) any { x, _ := v.(*model.Object).Get(k); return x }

func str(v any) string { s, _ := v.(string); return s }

func requestFor(t *testing.T, expect any) *model.Request {
	t.Helper()
	e, err := model.ParseExpect(expect)
	if err != nil {
		t.Fatalf("parse expect: %v", err)
	}
	r := &model.Request{}
	if e != nil {
		r.ExpectSet, r.Expect, r.Assertions = e.StatusSet, e.Status, e.Assertions
		if e.MaxTimeSet {
			r.MaxTimeMs = e.MaxTimeMs
		}
	}
	return r
}

func TestParityAssertions(t *testing.T) {
	root := loadParity(t)
	vars := model.VarMap{}
	for k, v := range get(root, "vars").(*model.Object).M {
		vars[k] = v.(string)
	}
	cases := get(root, "cases").([]any)
	if len(cases) == 0 {
		t.Fatal("no cases")
	}
	for _, c := range cases {
		name := str(get(c, "name"))
		t.Run(name, func(t *testing.T) {
			resp := get(c, "response")
			res := Response{Status: int(get(resp, "status").(float64)), TimeMs: get(resp, "timeMs").(float64), Body: str(get(resp, "body")), Error: str(get(resp, "error"))}
			for _, h := range get(resp, "headers").([]any) {
				p := h.([]any)
				res.Headers = append(res.Headers, [2]string{p[0].(string), p[1].(string)})
			}
			got := Evaluate(requestFor(t, get(c, "expect")), res, []model.VarMap{vars}, nil)
			if want := get(c, "passed").(bool); got.Passed != want {
				t.Errorf("passed = %v, want %v", got.Passed, want)
			}
			want := get(c, "checks").([]any)
			if len(got.Checks) != len(want) {
				t.Fatalf("got %d checks, want %d: %+v", len(got.Checks), len(want), got.Checks)
			}
			for i, w := range want {
				exp := Check{Label: str(get(w, "label")), Passed: get(w, "passed").(bool), Expected: str(get(w, "expected")), Received: str(get(w, "received"))}
				if got.Checks[i] != exp {
					t.Errorf("check %d:\n got  %+v\n want %+v", i, got.Checks[i], exp)
				}
			}
		})
	}
}

func TestParityInvalid(t *testing.T) {
	root := loadParity(t)
	for i, c := range get(root, "invalid").([]any) {
		_, err := model.ParseExpect(get(c, "expect"))
		want := str(get(c, "error"))
		if err == nil || err.Error() != want {
			t.Errorf("invalid %d: got %v, want %q", i, err, want)
		}
	}
}

func TestRedactAndMaskOrder(t *testing.T) {
	req := requestFor(t, mustOrdered(t, `{"assertions":[{"source":"json","path":"$.v","op":"equals","value":"x"},{"source":"header","name":"X-Api-Key","op":"exists"}]}`))
	res := Response{Status: 200, Body: `{"v":"leak-SECRET-123"}`, Headers: [][2]string{{"X-Api-Key", "k"}}}
	got := Evaluate(req, res, nil, func(s string) string {
		if s == `"leak-SECRET-123"` {
			return `"****"`
		}
		return s
	})
	if got.Checks[0].Received != `"****"` || got.Checks[1].Received != Mask || got.Checks[1].Expected != Mask {
		t.Errorf("%+v", got.Checks)
	}
	if got.Passed {
		t.Error("should fail")
	}
}

func TestJSStringify(t *testing.T) {
	v := mustOrdered(t, `{"b":1,"a":"<&>\u2028\u0001","c":[1.5,1e21,1e-7,null,true]}`)
	want := "{\"b\":1,\"a\":\"<&>\u2028\\u0001\",\"c\":[1.5,1e+21,1e-7,null,true]}"
	if got := model.CompactJSON(v); got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
}

func mustOrdered(t *testing.T, s string) any {
	t.Helper()
	v, err := model.DecodeOrdered([]byte(s))
	if err != nil {
		t.Fatal(err)
	}
	return v
}
