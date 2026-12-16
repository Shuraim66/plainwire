package discover

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func wr(t *testing.T, p, s string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestApplyFolderSettings(t *testing.T) {
	root := t.TempDir()
	api := filepath.Join(root, "plainwire")
	wr(t, filepath.Join(root, "_folder.json"), `{"kind":"folder","headers":[{"name":"X-Outside","value":"1"}]}`)
	wr(t, filepath.Join(api, "_folder.json"), `{"kind":"folder","headers":[{"name":"X-Tenant","value":"{{tenant}}"},{"name":"X-Root","value":"r"}],"auth":{"type":"bearer","token":"{{rootToken}}"}}`)
	wr(t, filepath.Join(api, "users", "_folder.json"), `{"kind":"folder","headers":[{"name":"x-root","value":"users"},{"name":"X-Off","value":"1","enabled":false}],"auth":{"type":"basic","username":"u","password":"{{pw}}"}}`)
	wr(t, filepath.Join(api, "users", "deep", "_folder.json"), `{"kind":"folder","auth":{"type":"inherit"}}`)
	wr(t, filepath.Join(api, "users", "deep", "get.json"), `{"kind":"request","name":"get","method":"GET","url":"http://x","auth":{"type":"inherit"},"headers":[{"name":"X-Tenant","value":"mine","enabled":false}]}`)
	wr(t, filepath.Join(api, "top.json"), `{"kind":"request","name":"top","method":"GET","url":"http://x","auth":{"type":"inherit"}}`)
	items, err := Discover(api)
	if err != nil {
		t.Fatal(err)
	}
	ApplyFolderSettings(items, api)
	by := map[string]Item{}
	for _, it := range items {
		by[it.Name] = it
	}
	get := by["get"].Request
	var hs []string
	for _, h := range get.Headers {
		hs = append(hs, h.Name+"="+h.Value+map[bool]string{true: "", false: "(off)"}[h.Enabled])
	}
	if strings.Join(hs, ",") != "x-root=users,X-Tenant=mine(off)" {
		t.Fatalf("headers: %v", hs)
	}
	if get.Auth.Type != "basic" || get.Auth.Password != "{{pw}}" {
		t.Fatalf("auth: %+v", get.Auth)
	}
	top := by["top"].Request
	if top.Auth.Type != "bearer" || top.Auth.Token != "{{rootToken}}" || len(top.Headers) != 2 || top.Headers[0].Name != "X-Tenant" {
		t.Fatalf("top: %+v %+v", top.Auth, top.Headers)
	}
	// Broken folder file: those requests become load errors naming the file.
	wr(t, filepath.Join(api, "users", "_folder.json"), `{bad`)
	items, _ = Discover(api)
	ApplyFolderSettings(items, api)
	for _, it := range items {
		if it.Name == "get" && !strings.Contains(it.LoadError, "users/_folder.json: invalid JSON") {
			t.Fatalf("want folder error, got %q", it.LoadError)
		}
		if it.Name == "top" && it.Request == nil {
			t.Fatal("top should still load")
		}
	}
}
