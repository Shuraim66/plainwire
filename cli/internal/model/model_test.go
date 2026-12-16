package model

import (
	"reflect"
	"strings"
	"testing"
)

func TestParseRequestDefaults(t *testing.T) {
	r, err := ParseRequest([]byte(`{"kind":"request"}`))
	if err != nil {
		t.Fatal(err)
	}
	if r.Name != "Untitled" || r.Method != "GET" || r.URL != "" || r.Body.Type != "none" || r.Auth.Type != "none" || r.Seq != nil || r.ExpectSet {
		t.Fatalf("bad defaults: %+v", r)
	}
}

func TestParseRequestFields(t *testing.T) {
	r, err := ParseRequest([]byte(`{"kind":"request","version":1,"name":"N","method":"post","url":"http://a","seq":2.5,
	"params":[{"name":"a","value":1},{"name":"b","value":"x","enabled":false},{"name":"c","enabled":true}],
	"headers":[{"name":"H","value":true}],
	"body":{"type":"graphql","content":"q","variables":"{}"},
	"auth":{"type":"bearer","token":"t","prefix":""},
	"expect":{"status":404}}`))
	if err != nil {
		t.Fatal(err)
	}
	if r.Method != "POST" || r.Name != "N" || r.Seq == nil || *r.Seq != 2.5 || !r.ExpectSet || r.Expect != 404 {
		t.Fatalf("%+v", r)
	}
	want := []KeyValue{{Name: "a", Value: "1", Enabled: true}, {Name: "b", Value: "x", Enabled: false}, {Name: "c", Value: "", Enabled: true}}
	if !reflect.DeepEqual(r.Params, want) {
		t.Fatalf("params %+v", r.Params)
	}
	if r.Headers[0].Value != "true" || r.Body.Type != "graphql" || r.Body.Variables != "{}" {
		t.Fatalf("%+v", r)
	}
	if r.Auth.Type != "bearer" || !r.Auth.HasPrefix || r.Auth.Prefix != "" || r.Auth.Token != "t" {
		t.Fatalf("auth %+v", r.Auth)
	}
	r2, _ := ParseRequest([]byte(`{"kind":"request","auth":{"type":"bearer","token":"t"}}`))
	if r2.Auth.HasPrefix {
		t.Fatal("prefix should be unset")
	}
	r3, _ := ParseRequest([]byte(`{"kind":"request","auth":{"type":"basic","username":"u","password":"p"}}`))
	if r3.Auth.Username != "u" || r3.Auth.Password != "p" {
		t.Fatal(r3.Auth)
	}
}

func TestParseRequestRefused(t *testing.T) {
	cases := map[string]string{
		"newer":     `{"kind":"request","version":2}`,
		"method":    `{"kind":"request","method":"TRACE"}`,
		"body":      `{"kind":"request","body":{"type":"multipart-mixed"}}`,
		"auth":      `{"kind":"request","auth":{"type":"kerberos"}}`,
		"notreq":    `{"kind":"other"}`,
		"badjson":   `{"kind":`,
		"params":    `{"kind":"request","params":{}}`,
		"paramItem": `{"kind":"request","headers":[1]}`,
		"trailing":  `{"kind":"request"} {}`,
	}
	for name, src := range cases {
		if _, err := ParseRequest([]byte(src)); err == nil {
			t.Errorf("%s: expected error", name)
		}
	}
	_, err := ParseRequest([]byte(`{"kind":"request","version":2}`))
	if !strings.Contains(err.Error(), "newer") {
		t.Errorf("version message: %v", err)
	}
}

func TestSubstitute(t *testing.T) {
	out, miss := Substitute("{{a}}/{{ b }}/{{c}}/{{c}}/{{d}}", []VarMap{{"a": "1"}, {"b": "2", "a": "x"}})
	if out != "1/2/{{c}}/{{c}}/{{d}}" || !reflect.DeepEqual(miss, []string{"c", "d"}) {
		t.Fatalf("%q %v", out, miss)
	}
	out, miss = Substitute("{{a}}", []VarMap{{"a": "{{a}}"}})
	if out != "{{a}}" || miss != nil {
		t.Fatalf("single pass: %q %v", out, miss)
	}
	out, _ = Substitute("{{y.z}}{{$k-1}}", []VarMap{{"y.z": "Y", "$k-1": "K"}})
	if out != "YK" {
		t.Fatal(out)
	}
}

func TestParseDotenv(t *testing.T) {
	v := ParseDotenv(strings.Join([]string{"# comment", "A=1", "export B=two", `C="quoted # not comment\nnext"`, "D='single'", "E=val # inline", "bad line", "F=", "", `G="a\tb\\c\"d"`, "H=x#y", "__proto__=bad", "constructor=bad", "1X=bad", "I='lit\\n'"}, "\r\n"))
	want := VarMap{"A": "1", "B": "two", "C": "quoted # not comment\nnext", "D": "single", "E": "val", "F": "", "G": "a\tb\\c\"d", "H": "x#y", "I": `lit\n`}
	if !reflect.DeepEqual(v, want) {
		t.Fatalf("got %#v", v)
	}
}

func TestParseEnvironments(t *testing.T) {
	e, err := ParseEnvironments([]byte(`{"kind":"environments","version":1,"environments":{"dev":{"s":"x","n":1,"b":true,"o":{"a":1},"z":null,"__proto__":"no","prototype":"no"},"constructor":{"a":"b"},"bad":"str"}}`))
	if err != nil {
		t.Fatal(err)
	}
	want := Environments{"dev": {"s": "x", "n": "1", "b": "true", "o": `{"a":1}`, "z": "null"}}
	if !reflect.DeepEqual(e, want) {
		t.Fatalf("%#v", e)
	}
	if _, err := ParseEnvironments([]byte(`{"kind":"x"}`)); err == nil {
		t.Fatal("wrong kind accepted")
	}
	if _, err := ParseEnvironments([]byte(`nope`)); err == nil {
		t.Fatal("bad json accepted")
	}
}

func TestLooksSecret(t *testing.T) {
	for _, s := range []string{"apiToken", "CLIENT_SECRET", "password", "api_key", "X-Api-Key", "sessionId", "authHeader"} {
		if !LooksSecret(s) {
			t.Errorf("%s should be secret", s)
		}
	}
	for _, s := range []string{"baseUrl", "id", "name"} {
		if LooksSecret(s) {
			t.Errorf("%s should not be secret", s)
		}
	}
}

func TestParseOAuth2AndAssertions(t *testing.T) {
	r, err := ParseRequest([]byte(`{"kind":"request","auth":{"type":"oauth2","tokenUrl":"https://a/t","clientId":"c","clientSecret":"s","scope":"","extraParams":[{"name":"x","value":"1","enabled":false}]},
		"expect":{"status":201,"maxTimeMs":500,"assertions":[{"source":"json","path":"$.a","op":"equals","value":{"z":1,"a":[true]}}]}}`))
	if err != nil {
		t.Fatal(err)
	}
	o := r.Auth.OAuth2
	if r.Auth.Type != "oauth2" || o == nil || o.Grant != "client_credentials" || o.ClientAuth != "basic" || o.Scope != "" || len(o.ExtraParams) != 1 || o.ExtraParams[0].Enabled {
		t.Fatalf("oauth2: %+v", o)
	}
	if !r.ExpectSet || r.Expect != 201 || r.MaxTimeMs != 500 || len(r.Assertions) != 1 {
		t.Fatalf("expect: %+v", r)
	}
	if got := CompactJSON(r.Assertions[0].Value); got != `{"z":1,"a":[true]}` {
		t.Errorf("assertion value order: %s", got)
	}
	// Newer versions are still refused before oauth2/expect validation.
	if _, err := ParseRequest([]byte(`{"kind":"request","version":2,"auth":{"type":"oauth2","grant":"password"}}`)); err == nil || !strings.Contains(err.Error(), "newer") {
		t.Errorf("version: %v", err)
	}
	for _, src := range []string{
		`{"kind":"request","expect":[]}`,
		`{"kind":"request","expect":{"assertions":{}}}`,
		`{"kind":"request","expect":{"maxTimeMs":1.5}}`,
		`{"kind":"request","expect":{"assertions":[{"source":"header","name":"a","op":"notContains","value":"x"}]}}`,
	} {
		if _, err := ParseRequest([]byte(src)); err == nil {
			t.Errorf("%s: expected error", src)
		}
	}
}

func TestParseSettings(t *testing.T) {
	r, err := ParseRequest([]byte(`{"kind":"request","settings":{"verifySsl":false,"followRedirects":false,"maxRedirects":3,"timeoutMs":500}}`))
	if err != nil {
		t.Fatal(err)
	}
	s := r.Settings
	if !s.SkipTLSVerify || !s.NoRedirects || s.MaxRedirects == nil || *s.MaxRedirects != 3 || s.TimeoutMs != 500 {
		t.Fatalf("%+v", s)
	}
	r, _ = ParseRequest([]byte(`{"kind":"request"}`))
	if r.Settings.SkipTLSVerify || r.Settings.NoRedirects || r.Settings.MaxRedirects != nil || r.Settings.TimeoutMs != 0 {
		t.Fatalf("defaults: %+v", r.Settings)
	}
	for _, bad := range []string{`{"verifySsl":"no"}`, `{"maxRedirects":51}`, `{"maxRedirects":1.5}`, `{"timeoutMs":0}`, `[]`} {
		if _, err := ParseRequest([]byte(`{"kind":"request","settings":` + bad + `}`)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}

func TestParseFileFields(t *testing.T) {
	r, err := ParseRequest([]byte(`{"kind":"request","body":{"type":"form-data","form":[{"name":"a","value":"x"},{"name":"f","value":"p/a.png","type":"file","contentType":"image/png","fileName":"z.png"}]}}`))
	if err != nil {
		t.Fatal(err)
	}
	f := r.Body.Form[1]
	if r.Body.Form[0].File || !f.File || f.Value != "p/a.png" || f.ContentType != "image/png" || f.FileName != "z.png" {
		t.Fatalf("%+v", r.Body.Form)
	}
	r, err = ParseRequest([]byte(`{"kind":"request","body":{"type":"binary","file":"a/b.bin"}}`))
	if err != nil || r.Body.File != "a/b.bin" {
		t.Fatalf("%v %+v", err, r)
	}
	for _, bad := range []string{
		`{"type":"form-urlencoded","form":[{"name":"a","value":"b","type":"file"}]}`,
		`{"type":"form-data","form":[{"name":"a","value":"b","type":"blob"}]}`,
	} {
		if _, err := ParseRequest([]byte(`{"kind":"request","body":` + bad + `}`)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}
