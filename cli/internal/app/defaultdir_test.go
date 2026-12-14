package app

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDefaultRequestsDir(t *testing.T) {
	dir := t.TempDir()
	if got := DefaultRequestsDir(dir); got != filepath.Join(dir, "plainwire") {
		t.Fatalf("empty: got %s", got)
	}
	if err := os.Mkdir(filepath.Join(dir, "api"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := DefaultRequestsDir(dir); got != filepath.Join(dir, "api") {
		t.Fatalf("legacy only: got %s", got)
	}
	if err := os.Mkdir(filepath.Join(dir, "plainwire"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := DefaultRequestsDir(dir); got != filepath.Join(dir, "plainwire") {
		t.Fatalf("both: got %s", got)
	}
}
