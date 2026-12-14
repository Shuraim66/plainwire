package runner

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Shuraim66/plainwire/cli/internal/build"
	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/model"
)

const fileSecret = "FILE-CONTENT-7f3a9c-never-logged"

type got struct {
	ct    string
	parts map[string]struct{ name, ct, data string }
	raw   []byte
	n     int
}

func uploadServer(t *testing.T, g *got) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		g.n++
		g.ct = r.Header.Get("Content-Type")
		g.parts = map[string]struct{ name, ct, data string }{}
		if strings.HasPrefix(g.ct, "multipart/") {
			mr, err := r.MultipartReader()
			if err != nil {
				t.Error(err)
				return
			}
			for {
				p, err := mr.NextPart()
				if err != nil {
					break
				}
				b, _ := io.ReadAll(p)
				g.parts[p.FormName()] = struct{ name, ct, data string }{p.FileName(), p.Header.Get("Content-Type"), string(b)}
			}
		} else {
			g.raw, _ = io.ReadAll(r.Body)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"ok":true}`)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func uploadRoot(t *testing.T) (root, outside string) {
	root, outside = t.TempDir(), t.TempDir()
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(filepath.Join(root, "fixtures"), 0o755))
	must(os.WriteFile(filepath.Join(root, "fixtures", "avatar.png"), []byte{0x89, 'P', 'N', 'G', 0, 255}, 0o644))
	must(os.WriteFile(filepath.Join(root, "fixtures", "notes.txt"), []byte(fileSecret), 0o644))
	must(os.WriteFile(filepath.Join(outside, "id_rsa"), []byte("PRIVATE KEY"), 0o600))
	must(os.Symlink(filepath.Join(outside, "id_rsa"), filepath.Join(root, "fixtures", "link-out")))
	return root, outside
}

func TestMultipartUploadRoundTrip(t *testing.T) {
	root, _ := uploadRoot(t)
	var g got
	srv := uploadServer(t, &g)
	r := req("POST", srv.URL+"/up")
	r.Body = model.Body{Type: "form-data", Form: []model.KeyValue{
		{Name: "title", Value: "Hello {{who}}", Enabled: true},
		{Name: "avatar", Value: "fixtures/avatar.png", Enabled: true, File: true},
		{Name: "notes", Value: "{{dir}}/notes.txt", Enabled: true, File: true, ContentType: "text/x-notes", FileName: "renamed.txt"},
		{Name: "off", Value: "fixtures/avatar.png", Enabled: false, File: true},
	}}
	s := Run(context.Background(), []discover.Item{item("up", r)}, Options{Redactor: NewRedactor(),
		Maps: []model.VarMap{{"who": "Ada", "dir": "fixtures"}}, ReadFile: build.NewFileReader(root, false)})
	res := s.Results[0]
	if !res.Passed {
		t.Fatalf("%+v", res)
	}
	if g.parts["title"].data != "Hello Ada" || g.parts["avatar"].name != "avatar.png" || g.parts["avatar"].ct != "image/png" || g.parts["avatar"].data != "\x89PNG\x00\xff" {
		t.Fatalf("parts %+v", g.parts)
	}
	if n := g.parts["notes"]; n.name != "renamed.txt" || n.ct != "text/x-notes" || n.data != fileSecret {
		t.Fatalf("notes %+v", n)
	}
	if _, ok := g.parts["off"]; ok {
		t.Fatal("disabled field sent")
	}
	js, _ := json.Marshal(s.Results)
	if strings.Contains(string(js), fileSecret) {
		t.Fatal("file contents leaked into results")
	}

	bin := req("PUT", srv.URL+"/bin")
	bin.Body = model.Body{Type: "binary", File: "fixtures/avatar.png"}
	res = Run(context.Background(), []discover.Item{item("bin", bin)}, Options{Redactor: NewRedactor(), ReadFile: build.NewFileReader(root, false)}).Results[0]
	if !res.Passed || g.ct != "application/octet-stream" || string(g.raw) != "\x89PNG\x00\xff" {
		t.Fatalf("binary: %+v ct=%q raw=%q", res, g.ct, g.raw)
	}
}

func TestUploadOutsideRootRefused(t *testing.T) {
	root, outside := uploadRoot(t)
	var g got
	srv := uploadServer(t, &g)
	for _, p := range []string{filepath.Join(outside, "id_rsa"), "../" + filepath.Base(outside) + "/id_rsa", "fixtures/link-out"} {
		r := req("POST", srv.URL)
		r.Body = model.Body{Type: "form-data", Form: []model.KeyValue{{Name: "f", Value: p, Enabled: true, File: true}}}
		res := Run(context.Background(), []discover.Item{item("x", r)}, Options{Redactor: NewRedactor(), ReadFile: build.NewFileReader(root, false)}).Results[0]
		if res.Passed || res.Sent || !strings.Contains(res.Reason, "outside the project root") || !strings.Contains(res.Reason, "(not sent)") {
			t.Fatalf("%s: %+v", p, res)
		}
	}
	if g.n != 0 {
		t.Fatalf("server was hit %d times", g.n)
	}
	// Explicit flag allows it.
	r := req("POST", srv.URL)
	r.Body = model.Body{Type: "binary", File: filepath.Join(outside, "id_rsa")}
	res := Run(context.Background(), []discover.Item{item("x", r)}, Options{Redactor: NewRedactor(), ReadFile: build.NewFileReader(root, true)}).Results[0]
	if !res.Passed || string(g.raw) != "PRIVATE KEY" {
		t.Fatalf("allowed: %+v", res)
	}
	// Missing file and no reader: not sent.
	r.Body.File = "fixtures/nope.bin"
	res = Run(context.Background(), []discover.Item{item("x", r)}, Options{Redactor: NewRedactor(), ReadFile: build.NewFileReader(root, false)}).Results[0]
	if res.Sent || !strings.Contains(res.Reason, "not found") {
		t.Fatalf("missing: %+v", res)
	}
	res = Run(context.Background(), []discover.Item{item("x", r)}, Options{Redactor: NewRedactor()}).Results[0]
	if res.Sent || !strings.Contains(res.Reason, "only be read when sending") {
		t.Fatalf("no reader: %+v", res)
	}
}
