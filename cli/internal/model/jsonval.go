package model

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
)

// Object is a JSON object that keeps key insertion order, like a JavaScript
// object parsed by JSON.parse (a duplicate key keeps its first position and
// takes the last value). Values are nil, bool, float64, string, []any or *Object.
type Object struct {
	Keys []string
	M    map[string]any
}

// Get returns the value for key.
func (o *Object) Get(key string) (any, bool) {
	v, ok := o.M[key]
	return v, ok
}

// DecodeOrdered parses JSON into ordered values (see Object).
func DecodeOrdered(data []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	v, err := decodeValue(dec)
	if err != nil {
		return nil, err
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, fmt.Errorf("unexpected data after JSON value")
	}
	return v, nil
}

func decodeValue(dec *json.Decoder) (any, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	switch t := tok.(type) {
	case json.Delim:
		switch t {
		case '{':
			o := &Object{M: map[string]any{}}
			for dec.More() {
				kt, err := dec.Token()
				if err != nil {
					return nil, err
				}
				k, _ := kt.(string)
				v, err := decodeValue(dec)
				if err != nil {
					return nil, err
				}
				if _, dup := o.M[k]; !dup {
					o.Keys = append(o.Keys, k)
				}
				o.M[k] = v
			}
			if _, err := dec.Token(); err != nil {
				return nil, err
			}
			return o, nil
		case '[':
			arr := []any{}
			for dec.More() {
				v, err := decodeValue(dec)
				if err != nil {
					return nil, err
				}
				arr = append(arr, v)
			}
			if _, err := dec.Token(); err != nil {
				return nil, err
			}
			return arr, nil
		}
		return nil, fmt.Errorf("unexpected delimiter %v", t)
	default:
		return t, nil // nil, bool, float64, string
	}
}

// Ordered converts plain decoded JSON (map[string]any) into ordered values,
// sorting keys. Ordered values pass through unchanged.
func Ordered(v any) any {
	switch t := v.(type) {
	case map[string]any:
		o := &Object{M: make(map[string]any, len(t))}
		for k, x := range t {
			o.Keys = append(o.Keys, k)
			o.M[k] = Ordered(x)
		}
		sort.Strings(o.Keys)
		return o
	case []any:
		out := make([]any, len(t))
		for i, x := range t {
			out[i] = Ordered(x)
		}
		return out
	case *Object:
		return t
	}
	return v
}

// CompactJSON serializes an ordered value like JavaScript JSON.stringify.
func CompactJSON(v any) string {
	var b strings.Builder
	writeJS(&b, v)
	return b.String()
}

func writeJS(b *strings.Builder, v any) {
	switch t := v.(type) {
	case nil:
		b.WriteString("null")
	case bool:
		b.WriteString(strconv.FormatBool(t))
	case float64:
		b.WriteString(formatNumber(t))
	case string:
		writeJSString(b, t)
	case []any:
		b.WriteByte('[')
		for i, x := range t {
			if i > 0 {
				b.WriteByte(',')
			}
			writeJS(b, x)
		}
		b.WriteByte(']')
	case *Object:
		b.WriteByte('{')
		for i, k := range t.Keys {
			if i > 0 {
				b.WriteByte(',')
			}
			writeJSString(b, k)
			b.WriteByte(':')
			writeJS(b, t.M[k])
		}
		b.WriteByte('}')
	case map[string]any:
		writeJS(b, Ordered(t))
	default:
		data, _ := json.Marshal(t)
		b.Write(data)
	}
}

// writeJSString escapes like JSON.stringify: only quote, backslash and C0 controls.
func writeJSString(b *strings.Builder, s string) {
	const hex = "0123456789abcdef"
	b.WriteByte('"')
	for _, r := range s {
		switch r {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if r < 0x20 {
				b.WriteString(`\u00`)
				b.WriteByte(hex[r>>4])
				b.WriteByte(hex[r&15])
			} else {
				b.WriteRune(r)
			}
		}
	}
	b.WriteByte('"')
}

// DeepEqual is JSON deep equality (numbers compare numerically, key order ignored).
func DeepEqual(a, b any) bool {
	a, b = Ordered(a), Ordered(b)
	switch x := a.(type) {
	case nil:
		return b == nil
	case bool, float64, string:
		return a == b
	case []any:
		y, ok := b.([]any)
		if !ok || len(x) != len(y) {
			return false
		}
		for i := range x {
			if !DeepEqual(x[i], y[i]) {
				return false
			}
		}
		return true
	case *Object:
		y, ok := b.(*Object)
		if !ok || len(x.M) != len(y.M) {
			return false
		}
		for k, xv := range x.M {
			yv, ok := y.M[k]
			if !ok || !DeepEqual(xv, yv) {
				return false
			}
		}
		return true
	}
	return false
}

// JSONType is the assertion type name: null, array, object, string, number, boolean.
func JSONType(v any) string {
	switch v.(type) {
	case nil:
		return "null"
	case []any:
		return "array"
	case *Object, map[string]any:
		return "object"
	case string:
		return "string"
	case float64:
		return "number"
	case bool:
		return "boolean"
	}
	return "undefined"
}
