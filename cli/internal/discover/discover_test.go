package discover

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func write(t *testing.T, root, rel, content string) string {
	t.Helper()
	p := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func req(name, seq string) string {
	s := `{"kind":"request","version":1,"name":"` + name + `","url":"http://x"`
	if seq != "" {
		s += `,"seq":` + seq
	}
	return s + "}"
}

func labels(items []Item) []string {
	var out []string
	for _, it := range items {
		out = append(out, it.Label)
	}
	return out
}

func TestDiscoverOrder(t *testing.T) {
	root := t.TempDir()
	write(t, root, "a.json", req("zeta", "2"))
	write(t, root, "b.json", req("alpha", ""))
	write(t, root, "c.json", req("Beta", ""))
	write(t, root, "d.json", req("first", "1"))
	write(t, root, "e.json", req("neg", "-1"))
	write(t, root, "f.json", req("Gamma", "2"))
	write(t, root, "environments.json", `{"kind":"environments","version":1,"environments":{}}`)
	write(t, root, "pkg.json", `{"name":"not ours"}`)
	write(t, root, "arr.json", `[1,2]`)
	write(t, root, "notes.txt", req("txt", "0"))
	write(t, root, ".hidden.json", req("hidden", "0"))
	write(t, root, "broken.json", `{"kind":`)
	write(t, root, "future.json", `{"kind":"request","version":99,"name":"F"}`)
	write(t, root, "Zoo/z.json", req("z", ""))
	write(t, root, "apple/x.json", req("x2", "5"))
	write(t, root, "apple/y.json", req("x1", "5"))
	write(t, root, "apple/deep/d.json", req("deep", ""))
	write(t, root, "apple/Inner/i.json", req("inner", ""))
	write(t, root, "node_modules/n.json", req("nm", "0"))
	write(t, root, ".git/g.json", req("git", "0"))
	write(t, root, ".dir/h.json", req("hd", "0"))
	if err := os.Symlink(filepath.Join(root, "a.json"), filepath.Join(root, "link.json")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(root, "apple"), filepath.Join(root, "linkdir")); err != nil {
		t.Fatal(err)
	}

	items, err := Discover(root)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"neg", "first", "Gamma", "zeta", "alpha", "Beta", "broken", "future",
		"apple/x1", "apple/x2", "apple/deep/deep", "apple/Inner/inner", "Zoo/z"}
	if got := labels(items); !reflect.DeepEqual(got, want) {
		t.Fatalf("order\n got %v\nwant %v", got, want)
	}
	for _, it := range items {
		switch it.Label {
		case "broken":
			if it.Request != nil || !strings.Contains(it.LoadError, "invalid JSON") {
				t.Errorf("broken: %+v", it)
			}
		case "future":
			if it.Request != nil || !strings.Contains(it.LoadError, "newer") || it.Name != "future" {
				t.Errorf("future: %+v", it)
			}
		default:
			if it.Request == nil || it.LoadError != "" {
				t.Errorf("%s: %+v", it.Label, it)
			}
		}
	}
	if items[8].Folder != "apple" || items[10].Folder != "apple/deep" {
		t.Errorf("folders %q %q", items[8].Folder, items[10].Folder)
	}
}

// Load-failed files sort by file name; check it explicitly.
func TestDiscoverLoadErrorUsesFileName(t *testing.T) {
	root := t.TempDir()
	write(t, root, "mmm.json", `{"kind":"request","version":2}`)
	write(t, root, "b.json", req("aaa", ""))
	write(t, root, "c.json", req("zzz", ""))
	items, _ := Discover(root)
	if got := labels(items); !reflect.DeepEqual(got, []string{"aaa", "mmm", "zzz"}) {
		t.Fatal(got)
	}
	if items[1].Name != "mmm" {
		t.Fatal(items[1].Name)
	}
}

func TestDiscoverSingleFile(t *testing.T) {
	root := t.TempDir()
	p := write(t, root, "sub/one.json", req("One", "3"))
	items, err := Discover(p)
	if err != nil || len(items) != 1 || items[0].Label != "One" || items[0].File != p || items[0].Request == nil {
		t.Fatalf("%v %+v", err, items)
	}
	env := write(t, root, "environments.json", `{"kind":"environments","environments":{}}`)
	if _, err := Discover(env); err == nil {
		t.Fatal("environments.json as single file should be refused")
	}
	if _, err := Discover(filepath.Join(root, "missing.json")); err == nil {
		t.Fatal("missing path should error")
	}
}

func TestLess(t *testing.T) {
	if !Less("apple", "Banana") || Less("Banana", "apple") || Less("b", "B") == Less("B", "b") {
		t.Fatal("Less wrong")
	}
}
