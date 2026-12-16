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

	"github.com/Shuraim66/plainwire/cli/internal/model"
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
	req, err := model.ParseRequest(data)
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

// ApplyFolderSettings applies _folder.json headers and auth to every loaded
// request. Folders are read from boundary (the requests folder) down to each
// file's folder; nothing above boundary is read, symlinked _folder.json files
// are ignored. A broken _folder.json turns the item into a load error.
func ApplyFolderSettings(items []Item, boundary string) {
	b, err := filepath.Abs(boundary)
	if err != nil {
		return
	}
	if r, err := filepath.EvalSymlinks(b); err == nil {
		b = r
	}
	cache := map[string]*model.FolderSettings{}
	errs := map[string]error{}
	read := func(dir, rel string) (*model.FolderSettings, error) {
		if fs, ok := cache[dir]; ok {
			return fs, errs[dir]
		}
		f := filepath.Join(dir, model.FolderFile)
		st, err := os.Lstat(f)
		if err != nil || !st.Mode().IsRegular() {
			cache[dir] = nil
			return nil, nil
		}
		data, err := os.ReadFile(f)
		if err == nil {
			var s model.FolderSettings
			if s, err = model.ParseFolderSettings(data, rel); err == nil {
				cache[dir] = &s
				return &s, nil
			}
		}
		name := model.FolderFile
		if rel != "" {
			name = rel + "/" + name
		}
		err = fmt.Errorf("%s: %v", name, err)
		cache[dir], errs[dir] = nil, err
		return nil, err
	}
	for i := range items {
		it := &items[i]
		if it.Request == nil {
			continue
		}
		dir, err := filepath.Abs(filepath.Dir(it.File))
		if err != nil {
			continue
		}
		if r, err := filepath.EvalSymlinks(dir); err == nil {
			dir = r
		}
		rel, err := filepath.Rel(b, dir)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			continue // outside the requests folder: no folder settings
		}
		var dirs []string
		for d := dir; ; d = filepath.Dir(d) {
			dirs = append([]string{d}, dirs...)
			if d == b || filepath.Dir(d) == d {
				break
			}
		}
		var chain []model.FolderSettings
		var ferr error
		for _, d := range dirs {
			r, _ := filepath.Rel(b, d)
			r = filepath.ToSlash(r)
			if r == "." {
				r = ""
			}
			s, err := read(d, r)
			if err != nil {
				ferr = err
				break
			}
			if s != nil {
				chain = append(chain, *s)
			}
		}
		if ferr != nil {
			it.LoadError = "folder settings: " + ferr.Error()
			it.Request = nil
			continue
		}
		it.Request = model.ApplyInherited(it.Request, chain)
	}
}
