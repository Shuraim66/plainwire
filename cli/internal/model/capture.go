package model

import (
	"regexp"
	"strconv"
	"strings"
)

// Capture mirrors Capture in src/model/schema.ts (additive "capture" array):
// after a response is received, a value from it is stored in a variable that
// later requests in the same run resolve as {{var}}. Memory only.
type Capture struct {
	Var    string
	Source string // json, header or status
	Path   string // json
	Name   string // header
	Secret bool
}

// MaxCaptures mirrors MAX_CAPTURES.
const MaxCaptures = 50

var captureVarRE = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.-]{0,99}$`)

// ParseCaptures validates "capture" (plain JSON values). nil means absent or empty.
// Error messages match parseCaptures in src/model/schema.ts.
func ParseCaptures(v any) ([]Capture, error) {
	if v == nil {
		return nil, nil
	}
	arr, ok := v.([]any)
	if !ok {
		return nil, ferr(`"capture" must be an array`)
	}
	if len(arr) > MaxCaptures {
		return nil, ferr(`"capture" has more than %d entries`, MaxCaptures)
	}
	var out []Capture
	for i, x := range arr {
		n := "capture[" + strconv.Itoa(i) + "]"
		o, ok := asMap(x)
		if !ok {
			return nil, ferr("%s must be an object", n)
		}
		name, _ := o["var"].(string)
		if !captureVarRE.MatchString(name) || name == "__proto__" || name == "constructor" || name == "prototype" {
			return nil, ferr(`%s: "var" must be a variable name (letters, digits, _ . -; starting with a letter or _)`, n)
		}
		src, _ := o["source"].(string)
		if src != "json" && src != "header" && src != "status" {
			return nil, ferr(`%s: "source" must be json, header or status`, n)
		}
		c := Capture{Var: name, Source: src}
		switch src {
		case "json":
			p, ok := o["path"].(string)
			if _, valid := ParseJSONPath(p); !ok || !valid {
				return nil, ferr(`%s: "path" must be a JSONPath like $.data[0].id`, n)
			}
			c.Path = p
		case "header":
			h, ok := o["name"].(string)
			if !ok || strings.TrimSpace(h) == "" {
				return nil, ferr(`%s: "name" (header name) is required`, n)
			}
			c.Name = h
		}
		if s, present := o["secret"]; present && s != nil {
			b, ok := s.(bool)
			if !ok {
				return nil, ferr(`%s: "secret" must be true or false`, n)
			}
			c.Secret = b
		}
		out = append(out, c)
	}
	return out, nil
}

func asMap(x any) (map[string]any, bool) {
	switch m := x.(type) {
	case map[string]any:
		return m, true
	case *Object:
		return m.M, true
	}
	return nil, false
}
