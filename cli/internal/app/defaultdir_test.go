package app

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDefaultRequestsDir(t *testing.T) {
	dir := t.TempDir()
	want := filepath.Join(dir, "plainwire")
	if got := DefaultRequestsDir(dir); got != want {
		t.Fatalf("empty: got %s", got)
	}
	// An api/ folder is not a requests folder.
	if err := os.Mkdir(filepath.Join(dir, "api"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := DefaultRequestsDir(dir); got != want {
		t.Fatalf("api/ present: got %s", got)
	}
}
