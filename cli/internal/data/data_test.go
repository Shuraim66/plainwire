package data

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/Shuraim66/plainwire/cli/internal/model"
)

// Same fixtures and expected rows as test/data-runs.test.ts (parity).
func TestFixturesParity(t *testing.T) {
	dir := filepath.Join("..", "..", "..", "test", "fixtures", "data")
	raw, err := os.ReadFile(filepath.Join(dir, "expected.json"))
	if err != nil {
		t.Fatal(err)
	}
	var want map[string][]model.VarMap
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}
	for kind, file := range map[string]string{"csv": "users.csv", "json": "users.json"} {
		got, err := Load(filepath.Join(dir, file))
		if err != nil {
			t.Fatal(kind, err)
		}
		if !reflect.DeepEqual(got, want[kind]) {
			t.Fatalf("%s: got %v want %v", kind, got, want[kind])
		}
	}
}

func TestErrors(t *testing.T) {
	cases := []struct{ text, kind, want string }{
		{"", "csv", "empty"},
		{"a,a\n1,2", "csv", `duplicate column "a"`},
		{"a,\n1,2", "csv", "empty name"},
		{"a b\n1", "csv", "not a valid variable name"},
		{"a,b\n1,2,3", "csv", "not valid CSV"},
		{`{"a":1}`, "json", "array of objects"},
		{`[1]`, "json", "item 1 is not an object"},
		{`[{"__proto__":1}]`, "json", "not allowed"},
		{`[`, "json", "not valid JSON"},
		{"a\n" + strings.Repeat("1\n", 10001), "csv", "limit is 10000"},
	}
	for _, c := range cases {
		if _, err := Parse([]byte(c.text), c.kind); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%q: got %v, want %q", c.text[:min(len(c.text), 20)], err, c.want)
		}
	}
}
