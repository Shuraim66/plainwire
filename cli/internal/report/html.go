package report

import (
	"fmt"
	"html/template"
	"io"
	"path/filepath"
	"sort"
	"time"

	"github.com/Shuraim66/plainwire/cli/internal/runner"
)

// Same sections as the extension's report (src/runner/htmlReport.ts):
// summary cards with p50/p95, one row per request (iteration column when
// iterated), failing checks and warnings. html/template escapes every value;
// the page has no scripts and loads nothing.
var htmlTmpl = template.Must(template.New("r").Parse(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{.Title}} - Plainwire run report</title><style>{{.CSS}}</style></head><body>
<h1>{{.Title}}</h1><p class="meta">{{range $i, $m := .Meta}}{{if $i}} &middot; {{end}}{{$m}}{{end}}</p>
<div class="cards"><div class="card"><b>{{.Total}}</b>requests</div><div class="card pass"><b>{{.Passed}}</b>passed</div><div class="card fail"><b>{{.Failed}}</b>failed</div>{{if .Skipped}}<div class="card skip"><b>{{.Skipped}}</b>skipped</div>{{end}}<div class="card"><b>{{.P50}} ms</b>p50</div><div class="card"><b>{{.P95}} ms</b>p95</div></div>
<table><thead><tr>{{if .Iter}}<th>#</th>{{end}}<th>Request</th><th>Method / URL</th><th>Status</th><th>Time</th><th>Result</th><th>Details</th></tr></thead><tbody>
{{range .Rows}}<tr>{{if $.Iter}}<td class="num">{{.R.Iteration}}</td>{{end}}<td>{{.R.Label}}</td><td class="mono">{{.R.Method}} {{.R.URL}}</td><td class="num">{{if .R.Sent}}{{.R.Status}}{{else}}-{{end}} <span class="meta">/ {{.R.Expected}}</span></td><td class="num">{{.Ms}} ms</td><td>{{if .R.Skipped}}<span class="skip">SKIPPED</span>{{else if .R.Passed}}<span class="pass">PASS</span>{{else}}<span class="fail">FAIL</span>{{end}}</td><td>{{.R.Reason}}{{if .R.Warning}}<div class="warn">&#9888; {{.R.Warning}}</div>{{end}}{{if .R.Assertions}}<ul class="checks">{{range .R.Assertions}}<li class="{{if .Passed}}pass{{else}}fail{{end}}">{{if .Passed}}&#10003;{{else}}&#10007;{{end}} {{.Label}}{{if not .Passed}}: expected {{.Expected}}, got {{.Received}}{{end}}</li>{{end}}</ul>{{end}}</td></tr>
{{end}}</tbody></table>
<p class="meta">Secrets are masked. This report has no scripts and loads nothing from the network.</p>
</body></html>
`))

// Kept identical to the extension's CSS.
const htmlCSS = `body{font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;margin:24px;color:#1f2328;background:#fff}
h1{font-size:20px;margin:0 0 4px}.meta{color:#59636e;margin:0 0 16px}
.cards{display:flex;gap:12px;flex-wrap:wrap;margin:0 0 20px}.card{border:1px solid #d1d9e0;border-radius:6px;padding:8px 14px;min-width:90px}
.card b{display:block;font-size:20px}.pass{color:#1a7f37}.fail{color:#cf222e}.skip{color:#9a6700}
table{border-collapse:collapse;width:100%;margin:0 0 24px}th,td{border-bottom:1px solid #d1d9e0;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#f6f8fa;font-weight:600}td.num{text-align:right;white-space:nowrap}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;word-break:break-all}
ul.checks{margin:4px 0 0;padding-left:18px}.warn{color:#9a6700;font-weight:600}h2{font-size:16px;margin:16px 0 8px}
@media (prefers-color-scheme:dark){body{background:#0d1117;color:#e6edf3}th{background:#161b22}th,td,.card{border-color:#30363d}.meta{color:#9198a1}}`

type htmlRow struct {
	R  runner.Result
	Ms int64
}

func writeHTML(w io.Writer, s runner.Summary, m Meta) error {
	at := m.GeneratedAt
	if at.IsZero() {
		at = time.Now()
	}
	iters := m.Iterations
	if iters < 1 {
		iters = 1
	}
	meta := []string{}
	if m.Environment != "" {
		meta = append(meta, "environment "+m.Environment)
	} else {
		meta = append(meta, "no environment")
	}
	plural := "s"
	if iters == 1 {
		plural = ""
	}
	meta = append(meta, fmt.Sprintf("%d iteration%s", iters, plural))
	if m.Parallel > 1 {
		meta = append(meta, fmt.Sprintf("%d in parallel", m.Parallel))
	}
	if m.DataFile != "" {
		meta = append(meta, "data "+m.DataFile)
	}
	meta = append(meta, fmt.Sprintf("%.2f s", s.Duration.Seconds()), "generated "+at.Format("2006-01-02 15:04:05")+" by plainwire-cli "+m.Version)
	var times []int64
	rows := make([]htmlRow, 0, len(s.Results))
	for _, r := range s.Results {
		ms := r.Duration.Milliseconds()
		rows = append(rows, htmlRow{R: r, Ms: ms})
		if r.Sent && !r.Skipped {
			times = append(times, ms)
		}
	}
	sort.Slice(times, func(i, j int) bool { return times[i] < times[j] })
	pct := func(p float64) int64 {
		if len(times) == 0 {
			return 0
		}
		i := int(p/100*float64(len(times))+0.999999999) - 1
		if i < 0 {
			i = 0
		}
		if i >= len(times) {
			i = len(times) - 1
		}
		return times[i]
	}
	title := filepath.Base(m.Path)
	if m.Path == "" {
		title = "plainwire run"
	}
	return htmlTmpl.Execute(w, map[string]any{
		"Title": title, "CSS": template.CSS(htmlCSS), "Meta": meta, "Total": len(s.Results), "Passed": s.Passed, "Failed": s.Failed,
		"Skipped": s.Skipped, "P50": pct(50), "P95": pct(95), "Iter": iters > 1, "Rows": rows,
	})
}
