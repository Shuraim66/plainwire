package build

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// MaxUploadBytes caps one uploaded file (mirrors src/http/files.ts).
const MaxUploadBytes = 100 * 1024 * 1024

// FileData is an upload read at send time. Its contents are never logged.
type FileData struct {
	Data     []byte
	BaseName string
}

// FileReader reads an upload by its variable-substituted path.
type FileReader func(path string) (*FileData, error)

var contentTypes = map[string]string{
	".json": "application/json", ".xml": "application/xml", ".txt": "text/plain", ".csv": "text/csv", ".html": "text/html", ".htm": "text/html",
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
	".pdf": "application/pdf", ".zip": "application/zip", ".gz": "application/gzip", ".tar": "application/x-tar",
	".mp3": "audio/mpeg", ".wav": "audio/wav", ".mp4": "video/mp4", ".webm": "video/webm",
	".js": "text/javascript", ".css": "text/css", ".md": "text/markdown", ".yaml": "application/yaml", ".yml": "application/yaml",
}

// GuessContentType mirrors guessContentType in src/http/files.ts (fixed table,
// not the OS mime database, so both sides agree).
func GuessContentType(name string) string {
	if ct, ok := contentTypes[strings.ToLower(filepath.Ext(name))]; ok {
		return ct
	}
	return "application/octet-stream"
}

func inside(root, p string) bool {
	rel, err := filepath.Rel(root, p)
	return err == nil && (rel == "." || (!strings.HasPrefix(rel, "..") && !filepath.IsAbs(rel)))
}

// NewFileReader reads uploads relative to root. Files whose real path
// (symlinks resolved) is outside root are refused unless allowOutside.
func NewFileReader(root string, allowOutside bool) FileReader {
	return func(p string) (*FileData, error) {
		if p == "" {
			return nil, fmt.Errorf("file upload: no file chosen")
		}
		abs := p
		if !filepath.IsAbs(abs) {
			abs = filepath.Join(root, p)
		}
		abs = filepath.Clean(abs)
		realRoot, err := filepath.EvalSymlinks(root)
		if err != nil {
			realRoot = root
		}
		real, err := filepath.EvalSymlinks(abs)
		if err != nil {
			real = abs
		}
		if !allowOutside && !inside(realRoot, real) {
			return nil, fmt.Errorf("file upload: %s is outside the project root (--root); not read. Use --allow-files-outside-root if this is intended", p)
		}
		st, err := os.Stat(abs)
		if err != nil {
			return nil, fmt.Errorf("file upload: %s not found (relative paths start at --root)", p)
		}
		if !st.Mode().IsRegular() {
			return nil, fmt.Errorf("file upload: %s is not a regular file", p)
		}
		if st.Size() > MaxUploadBytes {
			return nil, fmt.Errorf("file upload: %s is larger than %d MB", p, MaxUploadBytes/1024/1024)
		}
		data, err := os.ReadFile(abs)
		if err != nil {
			return nil, fmt.Errorf("file upload: %s could not be read", p)
		}
		return &FileData{Data: data, BaseName: filepath.Base(abs)}, nil
	}
}
