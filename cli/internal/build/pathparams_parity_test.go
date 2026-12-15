package build

import (
	"encoding/json"
	"os"
	"reflect"
	"sort"
	"testing"

	"github.com/Shuraim66/plainwire/cli/internal/model"
)

// Same golden cases as test/pathParams.test.ts.
func TestPathParamsParity(t *testing.T) {
	data, err := os.ReadFile("../../../test/fixtures/parity/pathparams.json")
	if err != nil {
		t.Fatal(err)
	}
	var g struct {
		Cases []struct {
			Name    string            `json:"name"`
			Request json.RawMessage   `json:"request"`
			Vars    map[string]string `json:"vars"`
			URL     string            `json:"url"`
			Missing []string          `json:"missing"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(data, &g); err != nil {
		t.Fatal(err)
	}
	for _, c := range g.Cases {
		req, err := model.ParseRequest(c.Request)
		if err != nil {
			t.Fatalf("%s: %v", c.Name, err)
		}
		b := Build(req, []model.VarMap{c.Vars})
		if b.URL != c.URL {
			t.Errorf("%s: url %q, want %q", c.Name, b.URL, c.URL)
		}
		got := append([]string{}, b.MissingVars...)
		sort.Strings(got)
		if len(got) == 0 {
			got = []string{}
		}
		if !reflect.DeepEqual(got, c.Missing) {
			t.Errorf("%s: missing %v, want %v", c.Name, got, c.Missing)
		}
	}
}
