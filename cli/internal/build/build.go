// Package build turns a request plus variables into a concrete HTTP request.
// It is a line-by-line port of src/http/build.ts; behaviour differences are bugs.
package build

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/textproto"
	"regexp"
	"strings"

	"github.com/Shuraim66/plainwire/cli/internal/model"
)

// Header is an ordered header pair (order and case preserved).
type Header struct{ Name, Value string }

// Built is the request ready to send.
type Built struct {
	Method      string
	URL         string
	Headers     []Header
	Body        []byte
	HasBody     bool
	MissingVars []string
	// FileError is set when an upload could not be read; nothing must be sent.
	// It never contains file contents.
	FileError string
}

var schemeRE = regexp.MustCompile(`(?i)^[a-z][a-z0-9+.-]*://`)

func enabled(kv model.KeyValue) bool { return kv.Enabled && strings.TrimSpace(kv.Name) != "" }

// Build constructs the request. maps are searched in order for each {{var}}.
// File uploads are not read (FileError is set); use BuildWithFiles to send.
func Build(req *model.Request, maps []model.VarMap) *Built {
	return BuildWithFiles(req, maps, nil)
}

// BuildWithFiles is Build with a reader for form-data file fields and binary bodies.
func BuildWithFiles(req *model.Request, maps []model.VarMap, readFile FileReader) *Built {
	var missing []string
	fileErr := ""
	read := func(p string) *FileData {
		if fileErr != "" || req.Method == "GET" || req.Method == "HEAD" {
			return nil
		}
		if readFile == nil {
			fileErr = "file upload: files can only be read when sending"
			return nil
		}
		fd, err := readFile(p)
		if err != nil {
			fileErr = err.Error()
			return nil
		}
		return fd
	}
	sub := func(s string) string {
		out, m := model.Substitute(s, maps)
		for _, x := range m {
			if !has(missing, x) {
				missing = append(missing, x)
			}
		}
		return out
	}

	pathMap := model.VarMap{}
	for _, pp := range req.PathParams {
		if enabled(pp) && pp.Value != "" {
			pathMap[strings.TrimSpace(pp.Name)] = sub(pp.Value)
		}
	}
	url, um := model.Substitute(strings.TrimSpace(req.URL), append([]model.VarMap{pathMap}, maps...))
	for _, x := range um {
		if !has(missing, x) {
			missing = append(missing, x)
		}
	}
	if url != "" && !schemeRE.MatchString(url) {
		url = "http://" + url
	}

	var qs []string
	for _, p := range req.Params {
		if enabled(p) {
			qs = append(qs, EncodeURIComponent(sub(p.Name))+"="+EncodeURIComponent(sub(p.Value)))
		}
	}
	if len(qs) > 0 {
		base, hash := url, ""
		if i := strings.Index(url, "#"); i >= 0 {
			base, hash = url[:i], url[i:]
		}
		sep := "?"
		if strings.Contains(base, "?") {
			sep = "&"
			if strings.HasSuffix(base, "?") || strings.HasSuffix(base, "&") {
				sep = ""
			}
		}
		url = base + sep + strings.Join(qs, "&") + hash
	}

	var headers []Header
	for _, h := range req.Headers {
		if enabled(h) {
			name, value := strings.TrimSpace(sub(h.Name)), strings.TrimSpace(sub(h.Value))
			if strings.EqualFold(name, "authorization") {
				value = NormalizeAuthorizationValue(value)
			}
			headers = append(headers, Header{name, value})
		}
	}
	hasHeader := func(n string) bool {
		for _, h := range headers {
			if strings.EqualFold(h.Name, n) {
				return true
			}
		}
		return false
	}

	switch req.Auth.Type {
	case "basic":
		token := base64.StdEncoding.EncodeToString([]byte(sub(req.Auth.Username) + ":" + sub(req.Auth.Password)))
		if !hasHeader("authorization") {
			headers = append(headers, Header{"Authorization", "Basic " + token})
		}
	case "bearer":
		prefix := "Bearer"
		if req.Auth.HasPrefix {
			prefix = sub(req.Auth.Prefix)
		}
		token := sub(req.Auth.Token)
		if !hasHeader("authorization") {
			headers = append(headers, Header{"Authorization", BearerHeaderValue(prefix, token)})
		}
	}

	var body []byte
	hasBody := false
	b := req.Body
	noBody := req.Method == "GET" || req.Method == "HEAD"
	setCT := func(ct string) {
		if !hasHeader("content-type") {
			headers = append(headers, Header{"Content-Type", ct})
		}
	}
	// Same quirk as the extension: for GET/HEAD the Content-Type default is
	// still added, but the body itself is dropped below.
	switch b.Type {
	case "json":
		body, hasBody = []byte(sub(b.Content)), true
		setCT("application/json")
	case "text":
		body, hasBody = []byte(sub(b.Content)), true
		setCT("text/plain")
	case "xml":
		body, hasBody = []byte(sub(b.Content)), true
		setCT("application/xml")
	case "graphql":
		var variables any
		haveVars := false
		if v := strings.TrimSpace(sub(b.Variables)); v != "" {
			if parsed, err := model.DecodeJSON([]byte(v)); err == nil {
				variables, haveVars = parsed, true
			}
		}
		query := sub(b.Content)
		body, hasBody = graphqlBody(query, variables, haveVars), true
		setCT("application/json")
	case "form-urlencoded":
		var parts []string
		for _, f := range b.Form {
			if enabled(f) {
				parts = append(parts, FormEncode(sub(f.Name))+"="+FormEncode(sub(f.Value)))
			}
		}
		body, hasBody = []byte(strings.Join(parts, "&")), true
		// fetch() sets this for URLSearchParams bodies when none is given.
		if !noBody {
			setCT("application/x-www-form-urlencoded;charset=UTF-8")
		}
	case "form-data":
		var buf bytes.Buffer
		w := multipart.NewWriter(&buf)
		for _, f := range b.Form {
			if !enabled(f) {
				continue
			}
			if !f.File {
				_ = w.WriteField(sub(f.Name), sub(f.Value))
				continue
			}
			fd := read(strings.TrimSpace(sub(f.Value)))
			if fd == nil {
				continue
			}
			name := fd.BaseName
			if f.FileName != "" {
				name = sub(f.FileName)
			}
			ct := GuessContentType(name)
			if f.ContentType != "" {
				ct = sub(f.ContentType)
			}
			hdr := textproto.MIMEHeader{}
			hdr.Set("Content-Disposition", fmt.Sprintf(`form-data; name="%s"; filename="%s"`, escapeQuotes(sub(f.Name)), escapeQuotes(name)))
			hdr.Set("Content-Type", ct)
			if pw, err := w.CreatePart(hdr); err == nil {
				_, _ = pw.Write(fd.Data)
			}
		}
		_ = w.Close()
		body, hasBody = buf.Bytes(), true
		// fetch() sets the multipart boundary header for FormData bodies.
		if !noBody {
			setCT(w.FormDataContentType())
		}
	case "binary":
		if fd := read(strings.TrimSpace(sub(b.File))); fd != nil {
			body = fd.Data
		}
		hasBody = true
		setCT("application/octet-stream")
	}
	if noBody {
		body, hasBody = nil, false
	}
	out := &Built{Method: req.Method, URL: url, Headers: headers, Body: body, HasBody: hasBody, MissingVars: missing}
	if !noBody {
		out.FileError = fileErr
	}
	return out
}

func has(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// graphqlBody mirrors JSON.stringify({query, variables}) key order.
func graphqlBody(query string, variables any, haveVars bool) []byte {
	var buf bytes.Buffer
	enc := func(v any) {
		e := json.NewEncoder(&buf)
		e.SetEscapeHTML(false)
		_ = e.Encode(v)
		buf.Truncate(buf.Len() - 1) // drop Encoder's newline
	}
	buf.WriteString(`{"query":`)
	enc(query)
	if haveVars {
		buf.WriteString(`,"variables":`)
		enc(variables)
	}
	buf.WriteString("}")
	return buf.Bytes()
}

// EncodeURIComponent matches JavaScript's encodeURIComponent.
func EncodeURIComponent(s string) string {
	return percentEncode(s, "-_.!~*'()", false)
}

// FormEncode matches URLSearchParams serialization (application/x-www-form-urlencoded).
func FormEncode(s string) string {
	return percentEncode(s, "*-._", true)
}

func percentEncode(s, safe string, spacePlus bool) string {
	const hex = "0123456789ABCDEF"
	var b strings.Builder
	// JS strings are UTF-16; lone surrogates cannot occur in Go strings from
	// JSON decoding (they become U+FFFD), so UTF-8 bytes are the right unit.
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', strings.IndexByte(safe, c) >= 0:
			b.WriteByte(c)
		case c == ' ' && spacePlus:
			b.WriteByte('+')
		default:
			b.WriteByte('%')
			b.WriteByte(hex[c>>4])
			b.WriteByte(hex[c&15])
		}
	}
	return b.String()
}

// escapeQuotes matches mime/multipart's escaping of Content-Disposition values.
func escapeQuotes(s string) string {
	return strings.NewReplacer("\\", "\\\\", `"`, "\\\"").Replace(s)
}

// NormalizeAuthorizationValue gives a raw Authorization header holding a bare
// token (no scheme, no whitespace) a "Bearer " prefix. Values with a scheme and
// empty values are unchanged, so nothing is double-prefixed. Mirrors
// normalizeAuthorizationValue in src/http/build.ts.
func NormalizeAuthorizationValue(value string) string {
	v := strings.TrimSpace(value)
	if v == "" || strings.ContainsAny(v, " \t\r\n\v\f") || strings.EqualFold(v, "bearer") {
		return v
	}
	return "Bearer " + v
}

const headerHint = `To send a token, use the Auth tab > Bearer, or a header named Authorization with the value "Bearer <token>".`

var headerNameRE = regexp.MustCompile("^[!#$%&'*+\\-.^_`|~0-9A-Za-z]+$")

// HeaderProblem returns a friendly message for the first header that cannot be
// sent, or "". Mirrors headerProblem in src/http/build.ts.
func HeaderProblem(headers []Header) string {
	for _, h := range headers {
		if !headerNameRE.MatchString(h.Name) {
			why := "it contains a character not allowed in header names"
			if strings.Contains(h.Name, ":") {
				why = `it contains ":" (put only the name here and the value in the Value column)`
			} else if strings.ContainsAny(h.Name, " \t\r\n\v\f") {
				why = "it contains a space"
			}
			return fmt.Sprintf("Header name %q is not valid: %s. %s Nothing was sent.", h.Name, why, headerHint)
		}
		bad := strings.ContainsAny(h.Value, "\r\n\x00")
		for _, r := range h.Value {
			if r > 0xff {
				bad = true
			}
		}
		if bad {
			return fmt.Sprintf("Header %q has a value that cannot be sent (line breaks or characters outside Latin-1). %s Nothing was sent.", h.Name, headerHint)
		}
	}
	return ""
}

// BearerHeaderValue is the Authorization value for Bearer auth. A token that
// already starts with the prefix and whitespace ("Bearer abc", any case) is
// sent as-is instead of "Bearer Bearer abc". Mirrors bearerHeaderValue in the
// extension (src/http/build.ts).
func BearerHeaderValue(prefix, token string) string {
	if prefix == "" {
		return token
	}
	t := strings.TrimLeft(token, " \t\r\n")
	if len(t) > len(prefix) && strings.EqualFold(t[:len(prefix)], prefix) {
		rest := t[len(prefix):]
		trimmed := strings.TrimLeft(rest, " \t\r\n")
		if len(trimmed) < len(rest) && trimmed != "" {
			return t
		}
	}
	return prefix + " " + token
}
