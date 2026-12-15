package model

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"math/big"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// VarMap maps variable names to values.
type VarMap map[string]string

var varRE = regexp.MustCompile(`\{\{\s*([A-Za-z0-9_.$-]+)\s*\}\}`)

// DynamicKey marks a VarMap that turns on dynamic variables ({{$uuid}},
// {{$guid}}, {{$timestamp}}, {{$randomInt}}, {{$vu}}, {{$iteration}}) for a
// substitution. Send paths add DynamicVars; nothing else does. The NUL byte
// means it never collides with a real name. Parity: src/model/variables.ts.
const DynamicKey = "\x00dynamic"

// DynamicVars is the marker map (see DynamicKey).
var DynamicVars = VarMap{DynamicKey: "1"}

// DynamicNames are the built-in dynamic variables ($guid is an alias of $uuid).
var DynamicNames = []string{"$uuid", "$guid", "$timestamp", "$randomInt", "$vu", "$iteration"}

// DynamicValue returns a fresh value of a dynamic variable (ok false for unknown
// names). $vu and $iteration are 1 outside a load run, where a map defines them.
func DynamicValue(name string) (string, bool) {
	switch name {
	case "$uuid", "$guid":
		return newUUID(), true
	case "$timestamp":
		return strconv.FormatInt(time.Now().Unix(), 10), true
	case "$randomInt":
		n, err := rand.Int(rand.Reader, big.NewInt(1001))
		if err != nil {
			return "0", true
		}
		return n.String(), true
	case "$vu", "$iteration":
		return "1", true
	}
	return "", false
}

// newUUID is a random (version 4) UUID.
func newUUID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// Substitute replaces {{name}} with the value from the first map that defines
// it. With DynamicVars among the maps, {{$uuid}} and the other built-ins are
// generated fresh per occurrence (a map defining the name still wins). Unknown
// variables, unknown {{$names}} included, are left as-is and returned in
// missing (first-seen order, no duplicates). Single pass: values are never re-expanded.
func Substitute(text string, maps []VarMap) (out string, missing []string) {
	dyn := false
	for _, m := range maps {
		if _, ok := m[DynamicKey]; ok {
			dyn = true
			break
		}
	}
	out = varRE.ReplaceAllStringFunc(text, func(whole string) string {
		name := varRE.FindStringSubmatch(whole)[1]
		for _, m := range maps {
			if v, ok := m[name]; ok {
				return v
			}
		}
		if dyn {
			if v, ok := DynamicValue(name); ok {
				return v
			}
		}
		if !contains(missing, name) {
			missing = append(missing, name)
		}
		return whole
	})
	return out, missing
}

// UnsafeKeys are never used as environment or variable names (parity with the extension).
var UnsafeKeys = map[string]bool{"__proto__": true, "constructor": true, "prototype": true}

var dotenvKeyRE = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.-]*$`)
var inlineCommentRE = regexp.MustCompile(`\s#`)

// ParseDotenv parses dotenv text: comments, `export KEY=`, single/double
// quotes, \n \r \t escapes in double quotes, inline # comments when unquoted.
func ParseDotenv(text string) VarMap {
	out := VarMap{}
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	for _, line0 := range strings.Split(text, "\n") {
		line := strings.TrimSpace(line0)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "export ") {
			line = strings.TrimSpace(line[7:])
		}
		eq := strings.Index(line, "=")
		if eq <= 0 {
			continue
		}
		key := strings.TrimSpace(line[:eq])
		if !dotenvKeyRE.MatchString(key) || UnsafeKeys[key] {
			continue
		}
		val := strings.TrimSpace(line[eq+1:])
		switch {
		case strings.HasPrefix(val, `"`):
			if end := strings.LastIndex(val, `"`); end > 0 {
				val = val[1:end]
			} else {
				val = val[1:]
			}
			val = unescapeDouble(val)
		case strings.HasPrefix(val, "'"):
			if end := strings.LastIndex(val, "'"); end > 0 {
				val = val[1:end]
			} else {
				val = val[1:]
			}
		default:
			if loc := inlineCommentRE.FindStringIndex(val); loc != nil {
				val = strings.TrimSpace(val[:loc[0]])
			}
		}
		out[key] = val
	}
	return out
}

func unescapeDouble(s string) string {
	var b strings.Builder
	rs := []rune(s)
	for i := 0; i < len(rs); i++ {
		if rs[i] == '\\' && i+1 < len(rs) {
			i++
			switch rs[i] {
			case 'n':
				b.WriteRune('\n')
			case 'r':
				b.WriteRune('\r')
			case 't':
				b.WriteRune('\t')
			default:
				b.WriteRune(rs[i])
			}
			continue
		}
		b.WriteRune(rs[i])
	}
	return b.String()
}

var secretNameRE = regexp.MustCompile(`(?i)(secret|token|password|passwd|pwd|api[-_]?key|apikey|private|credential|auth|session|cookie|client[-_]?secret)`)

// LooksSecret is the extension's heuristic for secret-looking names.
func LooksSecret(name string) bool { return secretNameRE.MatchString(name) }

// Environments is a parsed environments.json.
type Environments map[string]VarMap

// ParseEnvironments parses environments.json. Non-string values are JSON-encoded.
func ParseEnvironments(data []byte) (Environments, error) {
	raw, err := DecodeJSON(data)
	if err != nil {
		return nil, ferr("invalid JSON: %v", err)
	}
	o, ok := raw.(map[string]any)
	if !ok || o["kind"] != "environments" {
		return nil, ferr("not an environments file (missing \"kind\": \"environments\")")
	}
	out := Environments{}
	envs, _ := o["environments"].(map[string]any)
	for name, vars := range envs {
		vm, ok := vars.(map[string]any)
		if !ok || UnsafeKeys[name] {
			continue
		}
		m := VarMap{}
		for k, v := range vm {
			if UnsafeKeys[k] {
				continue
			}
			if s, ok := v.(string); ok {
				m[k] = s
			} else {
				b, _ := json.Marshal(v)
				m[k] = string(b)
			}
		}
		out[name] = m
	}
	return out, nil
}
