package model

import (
	"encoding/json"
	"math"
	"regexp"
	"strconv"
)

// Assertion is one declarative response check (docs/SCHEMA_PRELAUNCH.md section 2).
type Assertion struct {
	Source string // json, header, body
	Path   string // json source
	Name   string // header source
	Op     string
	// Value is an ordered JSON value (see Object); HasValue is false for exists/notExists.
	Value    any
	HasValue bool
}

// AssertionOps lists the valid ops per source.
var AssertionOps = map[string][]string{
	"json":   {"equals", "notEquals", "contains", "exists", "notExists", "type"},
	"header": {"equals", "contains", "exists", "notExists"},
	"body":   {"contains", "notContains"},
}

// JSONTypes are the valid values for op "type".
var JSONTypes = []string{"string", "number", "boolean", "null", "object", "array"}

var (
	pathRE = regexp.MustCompile(`^\$(?:\.[A-Za-z_$][A-Za-z0-9_$-]*|\[\d+\]|\["(?:[^"\\]|\\.)*"\])*$`)
	segRE  = regexp.MustCompile(`\.([A-Za-z_$][A-Za-z0-9_$-]*)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]`)
)

// ParseJSONPath parses the restricted JSONPath into segments (string or int).
// ok is false for an invalid path.
func ParseJSONPath(path string) (segs []any, ok bool) {
	if !pathRE.MatchString(path) {
		return nil, false
	}
	segs = []any{}
	for _, m := range segRE.FindAllStringSubmatchIndex(path[1:], -1) {
		s := path[1:]
		switch {
		case m[2] >= 0:
			segs = append(segs, s[m[2]:m[3]])
		case m[4] >= 0:
			n, err := strconv.ParseFloat(s[m[4]:m[5]], 64)
			if err != nil {
				return nil, false
			}
			segs = append(segs, n)
		default:
			var str string
			if err := json.Unmarshal([]byte(s[m[6]:m[7]]), &str); err != nil {
				return nil, false
			}
			segs = append(segs, str)
		}
	}
	return segs, true
}

func objGet(v any, key string) (any, bool) {
	switch t := v.(type) {
	case *Object:
		return t.Get(key)
	case map[string]any:
		x, ok := t[key]
		return x, ok
	}
	return nil, false
}

func isObject(v any) bool {
	switch v.(type) {
	case *Object, map[string]any:
		return true
	}
	return false
}

func parseAssertion(v any, i int) (Assertion, error) {
	n := "assertion " + strconv.Itoa(i+1)
	if !isObject(v) {
		return Assertion{}, ferr("%s: must be an object", n)
	}
	get := func(k string) any { x, _ := objGet(v, k); return x }
	src, isStr := get("source").(string)
	if _, known := AssertionOps[src]; !isStr || !known {
		return Assertion{}, ferr("%s: unknown assertion source \"%s\"", n, jsString(get("source"), "undefined"))
	}
	op, isStr := get("op").(string)
	if !isStr || !contains(AssertionOps[src], op) {
		return Assertion{}, ferr("%s: unknown assertion op \"%s\" for source \"%s\"", n, jsString(get("op"), "undefined"), src)
	}
	a := Assertion{Source: src, Op: op}
	switch src {
	case "json":
		p, ok := get("path").(string)
		if !ok || p == "" {
			return Assertion{}, ferr("%s: \"path\" is required", n)
		}
		if _, valid := ParseJSONPath(p); !valid {
			return Assertion{}, ferr("%s: invalid json path \"%s\"", n, p)
		}
		a.Path = p
	case "header":
		h, ok := get("name").(string)
		if !ok || h == "" {
			return Assertion{}, ferr("%s: \"name\" is required", n)
		}
		a.Name = h
	}
	if op != "exists" && op != "notExists" {
		val, present := objGet(v, "value")
		if !present {
			return Assertion{}, ferr("%s: \"value\" is required for op \"%s\"", n, op)
		}
		if _, isS := val.(string); src != "json" && !isS {
			return Assertion{}, ferr("%s: \"value\" must be a string", n)
		}
		if op == "type" {
			if s, isS := val.(string); !isS || !contains(JSONTypes, s) {
				return Assertion{}, ferr("%s: invalid type \"%s\"", n, jsString(val, "undefined"))
			}
		}
		a.Value, a.HasValue = Ordered(val), true
	}
	return a, nil
}

// Expect is the parsed "expect" object.
type Expect struct {
	StatusSet  bool
	Status     int
	MaxTimeSet bool
	MaxTimeMs  int
	Assertions []Assertion
}

// ParseExpect validates an "expect" value (plain or ordered JSON). nil means absent.
func ParseExpect(v any) (*Expect, error) {
	if v == nil {
		return nil, nil
	}
	if !isObject(v) {
		return nil, ferr("\"expect\" must be an object")
	}
	e := &Expect{}
	if s, ok := objGet(v, "status"); ok {
		if f, isNum := s.(float64); isNum {
			e.StatusSet, e.Status = true, int(f)
		}
	}
	if m, ok := objGet(v, "maxTimeMs"); ok {
		f, isNum := m.(float64)
		if !isNum || f != math.Trunc(f) || f <= 0 || math.IsInf(f, 0) {
			return nil, ferr("\"expect.maxTimeMs\" must be a positive integer")
		}
		e.MaxTimeSet, e.MaxTimeMs = true, int(f)
	}
	if as, ok := objGet(v, "assertions"); ok {
		arr, isArr := as.([]any)
		if !isArr {
			return nil, ferr("\"expect.assertions\" must be an array")
		}
		for i, x := range arr {
			a, err := parseAssertion(x, i)
			if err != nil {
				return nil, err
			}
			e.Assertions = append(e.Assertions, a)
		}
	}
	if !e.StatusSet && !e.MaxTimeSet && len(e.Assertions) == 0 {
		return nil, nil
	}
	return e, nil
}
