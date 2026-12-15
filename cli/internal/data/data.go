// Package data loads data files for data-driven runs: CSV with a header row
// or a JSON array of flat objects. Each row becomes a variable map. The
// contract mirrors src/runner/data.ts (docs/DATA_RUNS.md); both are tested
// against test/fixtures/data.
package data

import (
	"bytes"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"

	"github.com/Shuraim66/plainwire/cli/internal/model"
)

// Limits shared with the extension.
const (
	MaxRows  = 10000
	MaxBytes = 10 * 1024 * 1024
)

var nameRE = regexp.MustCompile(`^[A-Za-z0-9_.$-]+$`)

func checkNames(names []string) error {
	seen := map[string]bool{}
	for _, n := range names {
		switch {
		case n == "":
			return errors.New("data file: a column has an empty name")
		case !nameRE.MatchString(n):
			return fmt.Errorf("data file: %q is not a valid variable name (letters, digits, _ . $ - only)", n)
		case model.UnsafeKeys[n]:
			return fmt.Errorf("data file: %q is not allowed as a variable name", n)
		case seen[n]:
			return fmt.Errorf("data file: duplicate column %q", n)
		}
		seen[n] = true
	}
	return nil
}

// Load reads a .csv or .json data file.
func Load(path string) ([]model.VarMap, error) {
	st, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if st.Size() > MaxBytes {
		return nil, errors.New("data file is larger than 10 MB")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	lower := strings.ToLower(path)
	switch {
	case strings.HasSuffix(lower, ".csv"):
		return Parse(b, "csv")
	case strings.HasSuffix(lower, ".json"):
		return Parse(b, "json")
	}
	return nil, errors.New("data file must be .csv or .json")
}

// Parse parses data file contents of the given kind ("csv" or "json").
func Parse(b []byte, kind string) ([]model.VarMap, error) {
	b = bytes.TrimPrefix(b, []byte("\xef\xbb\xbf"))
	var rows []model.VarMap
	if kind == "json" {
		v, err := model.DecodeOrdered(b)
		if err != nil {
			return nil, fmt.Errorf("data file is not valid JSON: %v", err)
		}
		arr, ok := v.([]any)
		if !ok {
			return nil, errors.New(`data file: JSON must be an array of objects, e.g. [{"id": 1}, {"id": 2}]`)
		}
		for i, it := range arr {
			o, ok := it.(*model.Object)
			if !ok {
				return nil, fmt.Errorf("data file: item %d is not an object", i+1)
			}
			if err := checkNames(o.Keys); err != nil {
				return nil, err
			}
			m := model.VarMap{}
			for _, k := range o.Keys {
				m[k] = jsonValue(o.M[k])
			}
			rows = append(rows, m)
		}
	} else {
		r := csv.NewReader(bytes.NewReader(b))
		r.FieldsPerRecord = 0 // every record must match the header's count
		header, err := r.Read()
		if err == io.EOF {
			return nil, errors.New("data file is empty")
		}
		if err != nil {
			return nil, fmt.Errorf("data file is not valid CSV: %v", err)
		}
		names := make([]string, len(header))
		for i, n := range header {
			names[i] = strings.TrimSpace(n)
		}
		if err := checkNames(names); err != nil {
			return nil, err
		}
		for {
			rec, err := r.Read()
			if err == io.EOF {
				break
			}
			if err != nil {
				return nil, fmt.Errorf("data file is not valid CSV: %v", err)
			}
			m := model.VarMap{}
			for i, n := range names {
				m[n] = rec[i]
			}
			rows = append(rows, m)
		}
	}
	if len(rows) > MaxRows {
		return nil, fmt.Errorf("data file has %d rows; the limit is %d", len(rows), MaxRows)
	}
	return rows, nil
}

// jsonValue: strings as-is, numbers like JavaScript String(n), booleans,
// null as "", arrays/objects as JSON text (JSON.stringify).
func jsonValue(v any) string {
	switch t := v.(type) {
	case nil:
		return ""
	case string:
		return t
	case bool, float64:
		return model.CompactJSON(t)
	default:
		return model.CompactJSON(t)
	}
}
