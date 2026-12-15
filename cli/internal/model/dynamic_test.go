package model

import (
	"encoding/json"
	"os"
	"reflect"
	"regexp"
	"strconv"
	"testing"
	"time"
)

// Same golden cases as test/dynamic-vars.test.ts.
func TestDynamicParity(t *testing.T) {
	data, err := os.ReadFile("../../../test/fixtures/parity/dynamic.json")
	if err != nil {
		t.Fatal(err)
	}
	var g struct {
		Names   []string `json:"names"`
		Formats []struct {
			Text    string `json:"text"`
			Pattern string `json:"pattern"`
		} `json:"formats"`
		Unknown  []string `json:"unknown"`
		UserWins struct {
			Vars VarMap `json:"vars"`
			Text string `json:"text"`
			Want string `json:"want"`
		} `json:"userWins"`
	}
	if err := json.Unmarshal(data, &g); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(g.Names, DynamicNames) {
		t.Fatalf("names %v != %v", DynamicNames, g.Names)
	}
	for _, c := range g.Formats {
		out, missing := Substitute(c.Text, []VarMap{{"base": "x"}, DynamicVars})
		if len(missing) != 0 || !regexp.MustCompile(c.Pattern).MatchString(out) {
			t.Errorf("%q -> %q (missing %v), want /%s/", c.Text, out, missing, c.Pattern)
		}
	}
	for _, name := range g.Unknown {
		out, missing := Substitute("{{"+name+"}}", []VarMap{DynamicVars})
		if out != "{{"+name+"}}" || len(missing) != 1 || missing[0] != name {
			t.Errorf("unknown %s: %q %v", name, out, missing)
		}
	}
	if out, _ := Substitute(g.UserWins.Text, []VarMap{g.UserWins.Vars, DynamicVars}); out != g.UserWins.Want {
		t.Errorf("user var should win: %q", out)
	}
}

func TestDynamicFreshAndOff(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 500; i++ {
		out, _ := Substitute("{{$uuid}}", []VarMap{DynamicVars})
		if seen[out] {
			t.Fatal("duplicate uuid")
		}
		seen[out] = true
	}
	ts, _ := Substitute("{{$timestamp}}", []VarMap{DynamicVars})
	n, _ := strconv.ParseInt(ts, 10, 64)
	if d := time.Now().Unix() - n; d < -1 || d > 1 {
		t.Fatalf("timestamp %s", ts)
	}
	for i := 0; i < 300; i++ {
		s, _ := Substitute("{{$randomInt}}", []VarMap{DynamicVars})
		if v, err := strconv.Atoi(s); err != nil || v < 0 || v > 1000 {
			t.Fatalf("randomInt %s", s)
		}
	}
	// Without the marker (no send path), {{$uuid}} stays unresolved.
	if out, missing := Substitute("{{$uuid}}", nil); out != "{{$uuid}}" || len(missing) != 1 {
		t.Fatalf("%q %v", out, missing)
	}
}
