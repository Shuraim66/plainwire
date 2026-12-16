/**
 * Standalone HTML report for a collection run (extension). No scripts, no
 * external resources, every value HTML-escaped; results are already redacted
 * by the runner. Same sections as the CLI's --reporter html
 * (cli/internal/report/html.go).
 */
import { escapeHtml as e } from '../ui/util';
import type { IterationResult, IterationSummary } from './iterations';

export interface ReportMeta {
  title: string;
  environment?: string;
  generatedAt: string;
  tool: string;
}

const CSS = `body{font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;margin:24px;color:#1f2328;background:#fff}
h1{font-size:20px;margin:0 0 4px}.meta{color:#59636e;margin:0 0 16px}
.cards{display:flex;gap:12px;flex-wrap:wrap;margin:0 0 20px}.card{border:1px solid #d1d9e0;border-radius:6px;padding:8px 14px;min-width:90px}
.card b{display:block;font-size:20px}.pass{color:#1a7f37}.fail{color:#cf222e}.skip{color:#9a6700}
table{border-collapse:collapse;width:100%;margin:0 0 24px}th,td{border-bottom:1px solid #d1d9e0;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#f6f8fa;font-weight:600}td.num{text-align:right;white-space:nowrap}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;word-break:break-all}
ul.checks{margin:4px 0 0;padding-left:18px}details.logs pre{margin:4px 0 0;white-space:pre-wrap;font-size:12px}.warn{color:#9a6700;font-weight:600}h2{font-size:16px;margin:16px 0 8px}
@media (prefers-color-scheme:dark){body{background:#0d1117;color:#e6edf3}th{background:#161b22}th,td,.card{border-color:#30363d}.meta{color:#9198a1}}`;

function outcome(r: IterationResult): string {
  if (r.skipped) return '<span class="skip">SKIPPED</span>';
  return r.passed ? '<span class="pass">PASS</span>' : '<span class="fail">FAIL</span>';
}

function row(r: IterationResult, showIter: boolean): string {
  const checks = (r.assertions ?? []).map((c) => `<li class="${c.passed ? 'pass' : 'fail'}">${c.passed ? '&#10003;' : '&#10007;'} ${e(c.label)}${c.passed ? '' : `: expected ${e(c.expected)}, got ${e(c.received)}`}</li>`).join('');
  return `<tr>${showIter ? `<td class="num">${r.iteration}</td>` : ''}<td>${e(r.label)}</td><td class="mono">${e(r.method)} ${e(r.url)}</td>` +
    `<td class="num">${r.status || '-'} <span class="meta">/ ${e(r.expected)}</span></td><td class="num">${r.timeMs} ms</td><td>${outcome(r)}</td>` +
    `<td>${r.message ? e(r.message) : ''}${r.warning ? `<div class="warn">&#9888; ${e(r.warning)}</div>` : ''}${checks ? `<ul class="checks">${checks}</ul>` : ''}${r.scriptLogs?.length ? `<details class="logs"><summary>Script logs (${r.scriptLogs.length})</summary><pre>${e(r.scriptLogs.join('\n'))}</pre></details>` : ''}</td></tr>`;
}

export function htmlReport(s: IterationSummary, m: ReportMeta): string {
  const showIter = s.iterations > 1;
  const total = s.results.length;
  const meta = [
    m.environment ? `environment ${e(m.environment)}` : 'no environment',
    `${s.iterations} iteration${s.iterations === 1 ? '' : 's'}`,
    s.parallel > 1 ? `${s.parallel} in parallel` : '',
    s.dataFile ? `data ${e(s.dataFile)}` : '',
    `${(s.totalMs / 1000).toFixed(2)} s`,
    s.cancelled ? '<span class="fail">cancelled</span>' : '',
    `generated ${e(m.generatedAt)} by ${e(m.tool)}`,
  ].filter(Boolean).join(' &middot; ');
  const times = s.results.filter((r) => !r.skipped && r.status).map((r) => r.timeMs).sort((a, b) => a - b);
  const pct = (p: number) => (times.length ? times[Math.min(times.length - 1, Math.ceil((p / 100) * times.length) - 1)] : 0);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(m.title)} - Plainwire run report</title><style>${CSS}</style></head><body>
<h1>${e(m.title)}</h1><p class="meta">${meta}</p>
<div class="cards"><div class="card"><b>${total}</b>requests</div><div class="card pass"><b>${s.passed}</b>passed</div><div class="card fail"><b>${s.failed}</b>failed</div>${s.skipped ? `<div class="card skip"><b>${s.skipped}</b>skipped</div>` : ''}<div class="card"><b>${pct(50)} ms</b>p50</div><div class="card"><b>${pct(95)} ms</b>p95</div></div>
<table><thead><tr>${showIter ? '<th>#</th>' : ''}<th>Request</th><th>Method / URL</th><th>Status</th><th>Time</th><th>Result</th><th>Details</th></tr></thead><tbody>
${s.results.map((r) => row(r, showIter)).join('\n')}
</tbody></table>
<p class="meta">Secrets are masked. This report has no scripts and loads nothing from the network.</p>
</body></html>
`;
}
