package runner

// Data-driven and repeated runs, mirroring src/runner/iterations.ts
// (docs/DATA_RUNS.md): every iteration runs the whole collection in order with
// its own captured variables (captures never cross iterations); iterations
// may run in parallel (bounded); results are always reported in iteration
// order.

import (
	"context"
	"errors"
	"fmt"
	"net/http/cookiejar"
	"strconv"
	"sync"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/discover"
	"github.com/Shuraim66/plainwire/cli/internal/model"
	"github.com/Shuraim66/plainwire/cli/internal/oauth2"
)

// Limits shared with the extension.
const (
	MaxParallel   = 16
	MaxIterations = 10000
)

// IterOptions configures RunIterations.
type IterOptions struct {
	// Rows are data rows; iteration i uses Rows[i % len(Rows)]. Nil: no data.
	Rows []model.VarMap
	// Count is the number of iterations (0: len(Rows), or 1).
	Count int
	// Parallel is the number of concurrent iterations (0 or 1: sequential).
	Parallel int
	// DataIndex is where the row goes in Options.Maps (precedence position).
	DataIndex int
	// OwnJars gives every iteration a fresh in-memory cookie jar (used with
	// --cookies and parallel iterations, so iterations never share cookies).
	OwnJars bool
}

// Plan validates counts and returns (iterations, parallel).
func Plan(rows []model.VarMap, count, parallel int) (int, int, error) {
	if rows != nil && len(rows) == 0 {
		return 0, 0, errors.New("the data file has no rows")
	}
	n := count
	if n == 0 {
		n = len(rows)
		if n == 0 {
			n = 1
		}
	}
	if n < 1 || n > MaxIterations {
		return 0, 0, fmt.Errorf("--iterations must be 1 to %d", MaxIterations)
	}
	p := parallel
	if p == 0 {
		p = 1
	}
	if p < 1 || p > MaxParallel {
		return 0, 0, fmt.Errorf("--parallel must be 1 to %d", MaxParallel)
	}
	if p > n {
		p = n
	}
	return n, p, nil
}

// RunIterations runs items once per iteration. Options.OnResult is called in
// iteration order (buffered when parallel); Result.Iteration is set when there
// is more than one iteration.
func RunIterations(ctx context.Context, items []discover.Item, o Options, io IterOptions) (Summary, error) {
	n, par, err := Plan(io.Rows, io.Count, io.Parallel)
	if err != nil {
		return Summary{}, err
	}
	if o.Redactor == nil {
		o.Redactor = NewRedactor()
	}
	if o.Tokens == nil {
		o.Tokens = oauth2.NewCache()
	}
	for _, row := range io.Rows {
		o.Redactor.AddMap(row, true)
	}
	started := time.Now()
	per := make([][]Result, n)
	done := make([]bool, n)
	var mu sync.Mutex
	nextEmit := 0
	onResult := o.OnResult
	emitted := 0
	flush := func() {
		for nextEmit < n && done[nextEmit] {
			for _, r := range per[nextEmit] {
				if onResult != nil {
					onResult(r, emitted)
				}
				emitted++
			}
			nextEmit++
		}
	}
	work := make(chan int)
	var wg sync.WaitGroup
	for w := 0; w < par; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range work {
				io2 := o
				io2.OnResult = nil
				io2.Captured = model.VarMap{}
				if io.OwnJars {
					jar, _ := cookiejar.New(nil)
					io2.Jar = jar
				}
				maps := append([]model.VarMap(nil), o.Maps...)
				if io.Rows != nil {
					row := io.Rows[i%len(io.Rows)]
					at := io.DataIndex
					if at > len(maps) {
						at = len(maps)
					}
					maps = append(maps[:at], append([]model.VarMap{row}, maps[at:]...)...)
				}
				// {{$iteration}}: the data-row number (1-based) with a data file, else the iteration number.
				// Lowest precedence: a variable or data column named $iteration wins.
				iterNo := i + 1
				if len(io.Rows) > 0 {
					iterNo = i%len(io.Rows) + 1
				}
				maps = append(maps, model.VarMap{"$iteration": strconv.Itoa(iterNo)})
				io2.Maps = maps
				s := Run(ctx, items, io2)
				if n > 1 {
					for k := range s.Results {
						s.Results[k].Iteration = i + 1
					}
				}
				mu.Lock()
				per[i], done[i] = s.Results, true
				flush()
				mu.Unlock()
			}
		}()
	}
	for i := 0; i < n; i++ {
		if ctx.Err() != nil {
			break
		}
		work <- i
	}
	close(work)
	wg.Wait()
	var out Summary
	for _, rs := range per {
		for _, r := range rs {
			out.Results = append(out.Results, r)
			switch {
			case r.Skipped:
				out.Skipped++
			case r.Passed:
				out.Passed++
			default:
				out.Failed++
			}
		}
	}
	out.Duration = time.Since(started)
	return out, nil
}
