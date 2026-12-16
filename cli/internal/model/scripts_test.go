package model

import "testing"

func TestHasScripts(t *testing.T) {
	r, err := ParseRequest([]byte(`{"kind":"request","scripts":{"pre":"pw.variables.set('a','1')"}}`))
	if err != nil || !r.HasScripts {
		t.Fatalf("want HasScripts, got %v %v", r.HasScripts, err)
	}
	r, _ = ParseRequest([]byte(`{"kind":"request","scripts":{"pre":""}}`))
	if r.HasScripts {
		t.Fatal("empty scripts must not count")
	}
}
