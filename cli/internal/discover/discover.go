// Package discover finds request files and orders them exactly like the
// extension's tree (src/model/store.ts scanFolder):
//
//   - Entries whose name starts with "." are skipped, as are node_modules and .git.
//   - Only *.json files are read. Valid JSON without "kind":"request" is ignored.
//   - Within a folder, requests come first, sorted by seq ascending (missing seq
//     sorts last), ties by request name (case-insensitive, then byte order).
//     Files that fail to load sort by file name without extension, as missing seq.
//   - Then sub-folders, alphabetical by folder name (same comparison), each
//     expanded recursively (depth-first).
package discover

import (
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/shuraim/plainwire/cli/internal/model"
)

// Item is one discovered request (or a request file that failed to load).
type Item struct {
	File      string // path as given/joined
	Label     string // display path relative to the run root, e.g. "users/Get user"
	Folder    string // folder relative to the run root, "" at the top
	Name      string
	Request   *model.Request
	LoadError string
	seq       float64
}

// Less compares names like the extension (approximating localeCompare).
func Less(a, b string) bool {
	la, lb := strings.ToLower(a), strings.ToLower(b)
	if la != lb {
		return la < lb
	}
	return a < b
}

// Discover returns requests under path. A file path yields that single request.
func Discover(path string) ([]Item, error) {
	st, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !st.IsDir() {
		it, ok := readItem(path, "")
		if !ok {
			return nil, fmt.Errorf("%s is not a request file (missing \"kind\": \"request\")", path)
		}
		return []Item{it}, nil
	}
	var out []Item
	walk(path, "", &out)
	return out, nil
}

var ignoredDirs = map[string]bool{"node_modules": true, ".git": true}

func walk(dir, rel string, out *[]Item) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		*out = append(*out, Item{File: dir, Label: rel, Folder: rel, Name: filepath.Base(dir), LoadError: "cannot read folder: " + err.Error()})
		return
	}
	var reqs []Item
	var dirs []string
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		full := filepath.Join(dir, name)
		// Follow the extension: Dirent types, symlinks are neither file nor dir there.
		if e.Type()&os.ModeSymlink != 0 {
			continue
		}
		if e.IsDir() {
			if !ignoredDirs[name] {
				dirs = append(dirs, name)
			}
		} else if e.Type().IsRegular() && strings.HasSuffix(name, ".json") {
			if it, ok := readItem(full, rel); ok {
				reqs = append(reqs, it)
			}
		}
	}
	sort.SliceStable(reqs, func(i, j int) bool {
		if reqs[i].seq != reqs[j].seq {
			return reqs[i].seq < reqs[j].seq
		}
		return Less(reqs[i].Name, reqs[j].Name)
	})
	sort.SliceStable(dirs, func(i, j int) bool { return Less(dirs[i], dirs[j]) })
	*out = append(*out, reqs...)
	for _, d := range dirs {
		walk(filepath.Join(dir, d), joinRel(rel, d), out)
	}
}

func joinRel(rel, name string) string {
	if rel == "" {
		return name
	}
	return rel + "/" + name
}

func readItem(file, rel string) (Item, bool) {
	base := strings.TrimSuffix(filepath.Base(file), ".json")
	it := Item{File: file, Folder: rel, Name: base, seq: math.Inf(1)}
	data, err := os.ReadFile(file)
	if err != nil {
		it.LoadError = "cannot read file: " + err.Error()
		it.Label = joinRel(rel, base)
		return it, true
	}
	raw, err := model.DecodeJSON(data)
	if err != nil {
		it.LoadError = "invalid JSON: " + err.Error()
		it.Label = joinRel(rel, base)
		return it, true
	}
	if o, ok := raw.(map[string]any); !ok || o["kind"] != "request" {
		return it, false
	}
	req, err := model.NormalizeRequest(raw)
	if err != nil {
		it.LoadError = err.Error()
		it.Label = joinRel(rel, base)
		return it, true
	}
	it.Request, it.Name = req, req.Name
	if req.Seq != nil {
		it.seq = *req.Seq
	}
	it.Label = joinRel(rel, req.Name)
	return it, true
}
