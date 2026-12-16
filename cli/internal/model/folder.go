package model

import "strings"

// FolderFile holds folder-level headers and auth (see src/model/folderSettings.ts).
const FolderFile = "_folder.json"

// FolderSettings is a parsed _folder.json.
type FolderSettings struct {
	Rel     string
	Headers []KeyValue
	Auth    *Auth
}

// ParseFolderSettings parses a _folder.json file ("kind": "folder").
func ParseFolderSettings(data []byte, rel string) (FolderSettings, error) {
	raw, err := DecodeJSON(data)
	if err != nil {
		return FolderSettings{}, ferr("invalid JSON: %v", err)
	}
	o, ok := raw.(map[string]any)
	if !ok || o["kind"] != "folder" {
		return FolderSettings{}, ferr("not a folder settings file (missing \"kind\": \"folder\")")
	}
	fs := FolderSettings{Rel: rel}
	hs, err := kvList(o["headers"], "headers")
	if err != nil {
		return FolderSettings{}, err
	}
	for _, h := range hs {
		if strings.TrimSpace(h.Name) != "" {
			fs.Headers = append(fs.Headers, h)
		}
	}
	if a, ok := o["auth"]; ok && a != nil {
		auth, err := parseAuth(a)
		if err != nil {
			return FolderSettings{}, err
		}
		fs.Auth = &auth
	}
	return fs, nil
}

// ApplyInherited returns a copy of req with folder headers and auth applied,
// with the same rules as the extension: enabled folder headers, outer folders
// first, a closer folder or the request itself wins by name (any case, even a
// disabled request header); auth "inherit" takes the closest folder auth that
// is not "inherit", else none.
func ApplyInherited(req *Request, chain []FolderSettings) *Request {
	c := *req
	low := func(s string) string { return strings.ToLower(strings.TrimSpace(s)) }
	var inherited []KeyValue
	for _, lvl := range chain {
		names := map[string]bool{}
		for _, h := range lvl.Headers {
			names[low(h.Name)] = true
		}
		kept := inherited[:0:0]
		for _, h := range inherited {
			if !names[low(h.Name)] {
				kept = append(kept, h)
			}
		}
		for _, h := range lvl.Headers {
			if h.Enabled {
				kept = append(kept, KeyValue{Name: h.Name, Value: h.Value, Enabled: true})
			}
		}
		inherited = kept
	}
	own := map[string]bool{}
	for _, h := range req.Headers {
		own[low(h.Name)] = true
	}
	headers := []KeyValue{}
	for _, h := range inherited {
		if !own[low(h.Name)] {
			headers = append(headers, h)
		}
	}
	c.Headers = append(headers, req.Headers...)
	if c.Auth.Type == "inherit" {
		c.Auth = Auth{Type: "none"}
		for i := len(chain) - 1; i >= 0; i-- {
			if a := chain[i].Auth; a != nil && a.Type != "inherit" {
				c.Auth = *a
				break
			}
		}
	}
	return &c
}
