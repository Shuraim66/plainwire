// Package model mirrors the extension's request file format (version 1),
// environments.json and .env parsing. See src/model/schema.ts,
// src/model/environments.ts and src/model/variables.ts.
package model

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
)

// FormatVersion is the newest request file version this CLI understands.
const FormatVersion = 1

// Methods supported by the format.
var Methods = []string{"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}

// BodyTypes supported by the format.
var BodyTypes = []string{"none", "json", "text", "xml", "form-urlencoded", "form-data", "graphql"}

// KeyValue is a param, header or form field. Enabled defaults to true.
type KeyValue struct {
	Name    string
	Value   string
	Enabled bool
}

// Body of a request.
type Body struct {
	Type      string
	Content   string
	Variables string
	Form      []KeyValue
}

// Auth settings. Type is none, basic or bearer.
type Auth struct {
	Type      string
	Username  string
	Password  string
	Token     string
	Prefix    string
	HasPrefix bool
}

// Request is a normalized request file.
type Request struct {
	Name      string
	Method    string
	URL       string
	Seq       *float64
	Params    []KeyValue
	Headers   []KeyValue
	Body      Body
	Auth      Auth
	ExpectSet bool
	Expect    int
}

// FormatError reports an invalid request or environments file.
type FormatError struct{ Msg string }

func (e *FormatError) Error() string { return e.Msg }

func ferr(format string, a ...any) error { return &FormatError{fmt.Sprintf(format, a...)} }

// IsRequestObject reports whether raw JSON is an object with "kind":"request".
// Other JSON files are ignored by discovery.
func IsRequestObject(raw any) bool {
	o, ok := raw.(map[string]any)
	return ok && o["kind"] == "request"
}

// DecodeJSON parses JSON keeping numbers as float64 like JavaScript.
func DecodeJSON(data []byte) (any, error) {
	var raw any
	dec := json.NewDecoder(bytes.NewReader(data))
	if err := dec.Decode(&raw); err != nil {
		return nil, err
	}
	if dec.More() {
		return nil, fmt.Errorf("unexpected data after JSON value")
	}
	return raw, nil
}

// ParseRequest parses and validates request file text.
func ParseRequest(data []byte) (*Request, error) {
	raw, err := DecodeJSON(data)
	if err != nil {
		return nil, ferr("invalid JSON: %v", err)
	}
	return NormalizeRequest(raw)
}

// jsString mirrors String(v) for the scalar values request files contain.
func jsString(v any, def string) string {
	switch t := v.(type) {
	case nil:
		return def
	case string:
		return t
	case bool:
		if t {
			return "true"
		}
		return "false"
	case float64:
		return formatNumber(t)
	default:
		b, _ := json.Marshal(t)
		if _, isMap := t.(map[string]any); isMap {
			return "[object Object]"
		}
		return string(b)
	}
}

func formatNumber(f float64) string {
	b, _ := json.Marshal(f)
	return string(b)
}

func kvList(v any, field string) ([]KeyValue, error) {
	if v == nil {
		return nil, nil
	}
	arr, ok := v.([]any)
	if !ok {
		return nil, ferr("%q must be an array", field)
	}
	out := make([]KeyValue, 0, len(arr))
	for i, item := range arr {
		o, ok := item.(map[string]any)
		if !ok {
			return nil, ferr("\"%s[%d]\" must be an object", field, i)
		}
		out = append(out, KeyValue{Name: jsString(o["name"], ""), Value: jsString(o["value"], ""), Enabled: o["enabled"] != false})
	}
	return out, nil
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func parseBody(v any) (Body, error) {
	if v == nil {
		return Body{Type: "none"}, nil
	}
	o, ok := v.(map[string]any)
	if !ok {
		return Body{}, ferr("\"body\" must be an object")
	}
	b := Body{Type: jsString(o["type"], "none")}
	if !contains(BodyTypes, b.Type) {
		return Body{}, ferr("unknown body type %q", b.Type)
	}
	if c, ok := o["content"]; ok {
		b.Content = jsString(c, "")
	}
	if c, ok := o["variables"]; ok {
		b.Variables = jsString(c, "")
	}
	if f, ok := o["form"]; ok {
		form, err := kvList(f, "body.form")
		if err != nil {
			return Body{}, err
		}
		b.Form = form
	}
	return b, nil
}

func parseAuth(v any) (Auth, error) {
	if v == nil {
		return Auth{Type: "none"}, nil
	}
	o, ok := v.(map[string]any)
	if !ok {
		return Auth{}, ferr("\"auth\" must be an object")
	}
	switch t := o["type"]; t {
	case nil, "none":
		return Auth{Type: "none"}, nil
	case "basic":
		return Auth{Type: "basic", Username: jsString(o["username"], ""), Password: jsString(o["password"], "")}, nil
	case "bearer":
		a := Auth{Type: "bearer", Token: jsString(o["token"], "")}
		if p, ok := o["prefix"]; ok {
			a.Prefix, a.HasPrefix = jsString(p, ""), true
		}
		return a, nil
	default:
		return Auth{}, ferr("unknown auth type %q", jsString(t, ""))
	}
}

// NormalizeRequest validates a decoded JSON value. Newer versions are refused.
func NormalizeRequest(raw any) (*Request, error) {
	if !IsRequestObject(raw) {
		return nil, ferr("not a request file (missing \"kind\": \"request\")")
	}
	o := raw.(map[string]any)
	version := float64(FormatVersion)
	if v, ok := o["version"].(float64); ok {
		version = v
	}
	if version > FormatVersion {
		return nil, ferr("request file version %s is newer than supported version %d", formatNumber(version), FormatVersion)
	}
	method := strings.ToUpper(jsString(o["method"], "GET"))
	if !contains(Methods, method) {
		return nil, ferr("unsupported method %q", method)
	}
	r := &Request{Name: jsString(o["name"], "Untitled"), Method: method, URL: jsString(o["url"], "")}
	var err error
	if r.Params, err = kvList(o["params"], "params"); err != nil {
		return nil, err
	}
	if r.Headers, err = kvList(o["headers"], "headers"); err != nil {
		return nil, err
	}
	if r.Body, err = parseBody(o["body"]); err != nil {
		return nil, err
	}
	if r.Auth, err = parseAuth(o["auth"]); err != nil {
		return nil, err
	}
	if s, ok := o["seq"].(float64); ok {
		r.Seq = &s
	}
	if e, ok := o["expect"].(map[string]any); ok {
		if s, ok := e["status"].(float64); ok {
			r.ExpectSet, r.Expect = true, int(s)
		}
	}
	return r, nil
}
