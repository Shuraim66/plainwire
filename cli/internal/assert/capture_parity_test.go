package assert

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/Shuraim66/plainwire/cli/internal/model"
)

// Golden cases shared with the extension (src/assert/capture.ts).
func TestParityCaptures(t *testing.T) {
	data, err := os.ReadFile(filepath.FromSlash("../../../test/fixtures/parity/captures.json"))
	if err != nil {
		t.Fatal(err)
	}
	v, err := model.DecodeOrdered(data)
	if err != nil {
		t.Fatal(err)
	}
	root := v.(*model.Object)
	cases := get(root, "cases").([]any)
	if len(cases) == 0 {
		t.Fatal("no cases")
	}
	for _, c := range cases {
		t.Run(str(get(c, "name")), func(t *testing.T) {
			caps, err := model.ParseCaptures(get(c, "capture"))
			if err != nil {
				t.Fatal(err)
			}
			resp := get(c, "response")
			res := Response{Status: int(get(resp, "status").(float64)), Body: str(get(resp, "body")), Error: str(get(resp, "error"))}
			for _, h := range get(resp, "headers").([]any) {
				p := h.([]any)
				res.Headers = append(res.Headers, [2]string{p[0].(string), p[1].(string)})
			}
			got := EvaluateCaptures(caps, res)
			wantVars := model.VarMap{}
			for k, x := range get(c, "vars").(*model.Object).M {
				wantVars[k] = x.(string)
			}
			if !reflect.DeepEqual(got.Vars, wantVars) {
				t.Errorf("vars: got %v want %v", got.Vars, wantVars)
			}
			var wantSecrets []string
			for _, s := range get(c, "secrets").([]any) {
				wantSecrets = append(wantSecrets, s.(string))
			}
			if len(got.Secrets) != len(wantSecrets) || (len(wantSecrets) > 0 && !reflect.DeepEqual(got.Secrets, wantSecrets)) {
				t.Errorf("secrets: got %v want %v", got.Secrets, wantSecrets)
			}
			if got.Passed != get(c, "passed").(bool) {
				t.Errorf("passed: got %v", got.Passed)
			}
			wc := get(c, "checks").([]any)
			if len(got.Checks) != len(wc) {
				t.Fatalf("checks: got %d want %d", len(got.Checks), len(wc))
			}
			for i, w := range wc {
				want := Check{Label: str(get(w, "label")), Passed: get(w, "passed").(bool), Expected: str(get(w, "expected")), Received: str(get(w, "received"))}
				if got.Checks[i] != want {
					t.Errorf("check %d:\n got %+v\nwant %+v", i, got.Checks[i], want)
				}
			}
		})
	}
	for _, c := range get(root, "invalid").([]any) {
		want := str(get(c, "error"))
		t.Run("invalid "+want, func(t *testing.T) {
			_, err := model.ParseCaptures(get(c, "capture"))
			if err == nil || err.Error() != want {
				t.Fatalf("got %v want %q", err, want)
			}
		})
	}
}
