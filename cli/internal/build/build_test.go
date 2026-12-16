package build

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/Shuraim66/plainwire/cli/internal/model"
)

func kv(n, v string) model.KeyValue { return model.KeyValue{Name: n, Value: v, Enabled: true} }

func newReq(method, url string) *model.Request {
	return &model.Request{Name: "x", Method: method, URL: url, Body: model.Body{Type: "none"}, Auth: model.Auth{Type: "none"}}
}

func hasHeader(hs []Header, n, v string) bool {
	for _, h := range hs {
		if h.Name == n && h.Value == v {
			return true
		}
	}
	return false
}

func TestBuildSubstitutesEverything(t *testing.T) {
	r := newReq("POST", "{{base}}/items?x=1")
	r.Params = []model.KeyValue{kv("q", "{{q}}"), {Name: "off", Value: "1", Enabled: false}}
	r.Headers = []model.KeyValue{kv("X-Id", "{{id}}")}
	r.Body = model.Body{Type: "json", Content: `{"q":"{{q}}"}`}
	r.Auth = model.Auth{Type: "bearer", Token: "{{TOKEN}}"}
	b := Build(r, []model.VarMap{{"base": "https://h", "q": "a b", "id": "7", "TOKEN": "t"}})
	if b.URL != "https://h/items?x=1&q=a%20b" {
		t.Fatal(b.URL)
	}
	for _, h := range [][2]string{{"X-Id", "7"}, {"Authorization", "Bearer t"}, {"Content-Type", "application/json"}} {
		if !hasHeader(b.Headers, h[0], h[1]) {
			t.Errorf("missing header %v in %v", h, b.Headers)
		}
	}
	if string(b.Body) != `{"q":"a b"}` || !b.HasBody || len(b.MissingVars) != 0 {
		t.Fatalf("%+v", b)
	}
}

func TestBuildBasicMissingSchemeGET(t *testing.T) {
	r := newReq("GET", "example.com/{{p}}")
	r.Auth = model.Auth{Type: "basic", Username: "u", Password: "p"}
	r.Body = model.Body{Type: "text", Content: "ignored"}
	b := Build(r, nil)
	if b.URL != "http://example.com/{{p}}" || !reflect.DeepEqual(b.MissingVars, []string{"p"}) {
		t.Fatalf("%+v", b)
	}
	if !hasHeader(b.Headers, "Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("u:p"))) {
		t.Fatal(b.Headers)
	}
	if b.HasBody || b.Body != nil {
		t.Fatal("GET must drop body")
	}
	r.Method = "HEAD"
	if b := Build(r, nil); b.HasBody {
		t.Fatal("HEAD must drop body")
	}
}

func TestBuildExplicitAuthorizationWinsAndForm(t *testing.T) {
	r := newReq("POST", "http://a")
	r.Headers = []model.KeyValue{kv("authorization", "Custom z")}
	r.Auth = model.Auth{Type: "bearer", Token: "t"}
	r.Body = model.Body{Type: "form-urlencoded", Form: []model.KeyValue{kv("a", "{{v}}"), {Name: "b", Value: "2"}, kv("c d", "x y&z")}}
	b := Build(r, []model.VarMap{{"v": "1"}})
	var auth []Header
	for _, h := range b.Headers {
		if strings.EqualFold(h.Name, "authorization") {
			auth = append(auth, h)
		}
	}
	if !reflect.DeepEqual(auth, []Header{{"authorization", "Custom z"}}) {
		t.Fatal(auth)
	}
	if string(b.Body) != "a=1&c+d=x+y%26z" {
		t.Fatal(string(b.Body))
	}
	if !hasHeader(b.Headers, "Content-Type", "application/x-www-form-urlencoded;charset=UTF-8") {
		t.Fatal(b.Headers)
	}
	// basic also yields to an explicit header
	r.Auth = model.Auth{Type: "basic", Username: "u"}
	r.Headers = []model.KeyValue{kv("AUTHORIZATION", "X")}
	if n := len(Build(r, nil).Headers); n != 2 {
		t.Fatalf("expected Authorization + Content-Type, got %d", n)
	}
}

func TestBuildBearerPrefix(t *testing.T) {
	r := newReq("GET", "http://a")
	r.Auth = model.Auth{Type: "bearer", Token: "t", Prefix: "Token", HasPrefix: true}
	if b := Build(r, nil); !hasHeader(b.Headers, "Authorization", "Token t") {
		t.Fatal(b.Headers)
	}
	r.Auth = model.Auth{Type: "bearer", Token: "t", Prefix: "", HasPrefix: true}
	if b := Build(r, nil); !hasHeader(b.Headers, "Authorization", "t") {
		t.Fatal(b.Headers)
	}
}

func TestBuildFormData(t *testing.T) {
	r := newReq("POST", "http://a")
	r.Body = model.Body{Type: "form-data", Form: []model.KeyValue{kv("a", "{{v}}"), {Name: "off", Value: "x"}, kv("b", "2")}}
	b := Build(r, []model.VarMap{{"v": "1"}})
	var ct string
	for _, h := range b.Headers {
		if h.Name == "Content-Type" {
			ct = h.Value
		}
	}
	mt, params, err := mime.ParseMediaType(ct)
	if err != nil || mt != "multipart/form-data" || params["boundary"] == "" {
		t.Fatalf("ct %q", ct)
	}
	mr := multipart.NewReader(bytes.NewReader(b.Body), params["boundary"])
	got := map[string]string{}
	for {
		p, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		v, _ := io.ReadAll(p)
		got[p.FormName()] = string(v)
	}
	if !reflect.DeepEqual(got, map[string]string{"a": "1", "b": "2"}) {
		t.Fatal(got)
	}
}

func TestBuildGraphQL(t *testing.T) {
	r := newReq("POST", "http://a")
	r.Body = model.Body{Type: "graphql", Content: "query { a }", Variables: `{"n": {{n}}}`}
	if b := Build(r, []model.VarMap{{"n": "3"}}); string(b.Body) != `{"query":"query { a }","variables":{"n":3}}` || !hasHeader(b.Headers, "Content-Type", "application/json") {
		t.Fatal(string(b.Body))
	}
	r.Body.Variables = "  "
	if b := Build(r, nil); string(b.Body) != `{"query":"query { a }"}` {
		t.Fatal(string(b.Body))
	}
	r.Body.Variables = "{bad"
	if b := Build(r, nil); string(b.Body) != `{"query":"query { a }"}` {
		t.Fatal(string(b.Body))
	}
	r.Body.Content = "<a & b>"
	r.Body.Variables = ""
	if b := Build(r, nil); string(b.Body) != `{"query":"<a & b>"}` {
		t.Fatal("HTML must not be escaped like JSON.stringify:", string(b.Body))
	}
}

func TestBuildContentTypes(t *testing.T) {
	for typ, ct := range map[string]string{"json": "application/json", "text": "text/plain", "xml": "application/xml"} {
		r := newReq("PUT", "http://a")
		r.Body = model.Body{Type: typ, Content: "c"}
		if b := Build(r, nil); !hasHeader(b.Headers, "Content-Type", ct) || string(b.Body) != "c" {
			t.Errorf("%s: %+v", typ, b)
		}
		r.Headers = []model.KeyValue{kv("content-type", "custom")}
		if b := Build(r, nil); len(b.Headers) != 1 {
			t.Errorf("%s: explicit content-type should win: %v", typ, b.Headers)
		}
	}
	r := newReq("POST", "http://a")
	if b := Build(r, nil); b.HasBody || len(b.Headers) != 0 {
		t.Fatalf("none body: %+v", b)
	}
}

func TestBuildURLParams(t *testing.T) {
	cases := []struct{ url, want string }{
		{"http://h/p", "http://h/p?a=1&b=x%20y"},
		{"http://h/p?", "http://h/p?a=1&b=x%20y"},
		{"http://h/p?z=0&", "http://h/p?z=0&a=1&b=x%20y"},
		{"http://h/p?z=0", "http://h/p?z=0&a=1&b=x%20y"},
		{"http://h/p#frag", "http://h/p?a=1&b=x%20y#frag"},
		{"http://h/p?z#f?g", "http://h/p?z&a=1&b=x%20y#f?g"},
		{"  h/p  ", "http://h/p?a=1&b=x%20y"},
		{"HTTPS://h", "HTTPS://h?a=1&b=x%20y"},
		{"ftp://h", "ftp://h?a=1&b=x%20y"},
	}
	for _, c := range cases {
		r := newReq("GET", c.url)
		r.Params = []model.KeyValue{kv("a", "1"), kv("  ", "skip"), {Name: "d", Value: "x"}, kv("b", "x y")}
		if b := Build(r, nil); b.URL != c.want {
			t.Errorf("%q: got %q want %q", c.url, b.URL, c.want)
		}
	}
	if b := Build(newReq("GET", ""), nil); b.URL != "" {
		t.Fatal(b.URL)
	}
	r := newReq("GET", "http://h")
	r.Params = []model.KeyValue{kv("k&=", "é/?")}
	if b := Build(r, nil); b.URL != "http://h?k%26%3D=%C3%A9%2F%3F" {
		t.Fatal(b.URL)
	}
}

func TestBuildDisabledHeadersSkipped(t *testing.T) {
	r := newReq("GET", "http://h")
	r.Headers = []model.KeyValue{{Name: "Off", Value: "1"}, kv(" ", "blank"), kv("On", "2")}
	if b := Build(r, nil); !reflect.DeepEqual(b.Headers, []Header{{"On", "2"}}) {
		t.Fatal(b.Headers)
	}
}

func TestBuildMissingVarsOrder(t *testing.T) {
	r := newReq("POST", "http://{{host}}/{{a}}")
	r.Params = []model.KeyValue{kv("{{pn}}", "{{pv}}")}
	r.Headers = []model.KeyValue{kv("X", "{{h}} {{a}}")}
	r.Auth = model.Auth{Type: "bearer", Token: "{{tok}}"}
	r.Body = model.Body{Type: "json", Content: "{{body}}"}
	b := Build(r, []model.VarMap{{}})
	want := []string{"host", "a", "pn", "pv", "h", "tok", "body"}
	if !reflect.DeepEqual(b.MissingVars, want) {
		t.Fatalf("got %v want %v", b.MissingVars, want)
	}
	r.Auth = model.Auth{Type: "basic", Username: "{{u}}", Password: "{{pw}}"}
	r.Body = model.Body{Type: "form-urlencoded", Form: []model.KeyValue{kv("f", "{{fv}}")}}
	b = Build(r, nil)
	want = []string{"host", "a", "pn", "pv", "h", "u", "pw", "fv"}
	if !reflect.DeepEqual(b.MissingVars, want) {
		t.Fatalf("got %v want %v", b.MissingVars, want)
	}
}

func TestEncodeURIComponent(t *testing.T) {
	cases := map[string]string{
		"!'()*~-_.":       "!'()*~-_.",
		"a b+c/d?e#f&g=h": "a%20b%2Bc%2Fd%3Fe%23f%26g%3Dh",
		"é€😀":             "%C3%A9%E2%82%AC%F0%9F%98%80",
		"@:$,;[]":         "%40%3A%24%2C%3B%5B%5D",
		"%":               "%25",
	}
	for in, want := range cases {
		if got := EncodeURIComponent(in); got != want {
			t.Errorf("%q: got %q want %q", in, got, want)
		}
	}
	if got := FormEncode("a b!'()~*"); got != "a+b%21%27%28%29%7E*" {
		t.Errorf("FormEncode: %q", got)
	}
}

func TestBearerHeaderValueParity(t *testing.T) {
	// Same golden cases as test/bearer.test.ts.
	data, err := os.ReadFile("../../../test/fixtures/parity/bearer.json")
	if err != nil {
		t.Fatal(err)
	}
	var g struct {
		Cases []struct{ Prefix, Token, Want string } `json:"cases"`
	}
	if err := json.Unmarshal(data, &g); err != nil {
		t.Fatal(err)
	}
	if len(g.Cases) == 0 {
		t.Fatal("no cases")
	}
	for _, c := range g.Cases {
		if got := BearerHeaderValue(c.Prefix, c.Token); got != c.Want {
			t.Errorf("BearerHeaderValue(%q, %q) = %q, want %q", c.Prefix, c.Token, got, c.Want)
		}
	}
}

func TestHeaderNormalizationParity(t *testing.T) {
	// Same golden cases as test/bearer.test.ts.
	data, err := os.ReadFile("../../../test/fixtures/parity/headers.json")
	if err != nil {
		t.Fatal(err)
	}
	var g struct {
		Authorization []struct{ Value, Want string } `json:"authorization"`
		Problems      []struct{ Name, Value, Want string } `json:"problems"`
	}
	if err := json.Unmarshal(data, &g); err != nil {
		t.Fatal(err)
	}
	if len(g.Authorization) == 0 || len(g.Problems) == 0 {
		t.Fatal("no cases")
	}
	for _, c := range g.Authorization {
		if got := NormalizeAuthorizationValue(c.Value); got != c.Want {
			t.Errorf("NormalizeAuthorizationValue(%q) = %q, want %q", c.Value, got, c.Want)
		}
		r := &model.Request{Method: "GET", URL: "http://x/", Headers: []model.KeyValue{{Name: " authorization ", Value: c.Value, Enabled: true}}}
		b := Build(r, nil)
		if len(b.Headers) != 1 || b.Headers[0].Name != "authorization" || b.Headers[0].Value != c.Want {
			t.Errorf("Build Authorization %q: %+v", c.Value, b.Headers)
		}
	}
	for _, c := range g.Problems {
		if got := HeaderProblem([]Header{{c.Name, c.Value}}); got != c.Want {
			t.Errorf("HeaderProblem(%q, %q) = %q, want %q", c.Name, c.Value, got, c.Want)
		}
	}
}
