import type { RunResult, RunSummary } from '../runner/runner';
import { escapeHtml } from './util';

/** Pure HTML builders for the collection runner panel (no vscode import, unit-testable). */

const KNOWN = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'WS', 'SSE', 'GRPC', 'SIO']);

export function methodBadge(method: string): string {
  const m = (method || '').toUpperCase();
  const cls = KNOWN.has(m) ? m : 'OTHER';
  const text = m === 'DELETE' ? 'DEL' : m;
  return `<span class="m ${cls}">${escapeHtml(text)}</span>`;
}

/** Text shown for a failure: "expected X, received Y" plus any error message. */
export function failureDetail(r: RunResult): string {
  const parts: string[] = [];
  const statusOk = r.status > 0 && (r.expected === '2xx' ? r.status >= 200 && r.status < 300 : String(r.status) === r.expected);
  // Status matched but an assertion failed: the message lists the failing checks.
  if (statusOk && r.message) return r.message;
  if (r.status) parts.push(`expected ${r.expected}, received ${r.status}`);
  else if (r.expected) parts.push(`expected ${r.expected}, received no response`);
  if (r.message) parts.push(r.message);
  return parts.join(' - ');
}

export function resultRow(r: RunResult, index: number): string {
  if (r.skipped) {
    return `<tr class="skip"><td class="mk"><span class="muted" title="skipped">&#8211;</span></td><td class="muted num">${index + 1}</td>` +
      `<td class="req">${methodBadge(r.method)} ${escapeHtml(r.label)}</td><td class="mono muted">-</td><td class="num">-</td>` +
      `<td class="note"><span class="muted">${escapeHtml(r.message ?? 'skipped')}</span></td></tr>`;
  }
  const mark = r.passed ? '<span class="ok" title="passed">&#10003;</span>' : '<span class="err" title="failed">&#10007;</span>';
  const statusCls = !r.status ? 'muted' : r.status < 400 && r.passed ? 'ok' : 'err';
  const checks = r.assertions?.length ? `${r.assertions.filter((c) => c.passed).length}/${r.assertions.length} checks passed` : '';
  const passNote = [r.message, checks].filter(Boolean).join(' - ');
  const warn = r.warning ? `<span class="warn tls-off">&#9888; ${escapeHtml(r.warning)}</span> ` : '';
  const logs = r.scriptLogs?.length ? `<details class="script-logs"><summary>Script logs (${r.scriptLogs.length})</summary><pre>${escapeHtml(r.scriptLogs.join('\n'))}</pre></details>` : '';
  const note = warn + (r.passed ? (passNote ? `<span class="muted">${escapeHtml(passNote)}</span>` : '') : `<span class="err">${escapeHtml(failureDetail(r))}</span>`);
  return `<tr class="${r.passed ? 'pass' : 'fail'}"><td class="mk">${mark}</td><td class="muted num">${index + 1}</td>` +
    `<td class="req">${methodBadge(r.method)} ${escapeHtml(r.label)}</td>` +
    `<td class="mono ${statusCls}">${r.status ? r.status : '-'}</td>` +
    `<td class="num">${Math.round(r.timeMs)} ms</td><td class="note">${note}${logs}</td></tr>`;
}

export interface RunnerViewState {
  title: string;
  env: string | undefined;
  total: number;
  results: RunResult[];
  summary?: RunSummary;
}

export function summaryHtml(s: RunnerViewState): string {
  const passed = s.summary?.passed ?? s.results.filter((r) => r.passed).length;
  const skipped = s.summary?.skipped ?? s.results.filter((r) => r.skipped).length;
  const failed = s.summary?.failed ?? s.results.length - passed - skipped;
  const done = s.results.length;
  let state: string;
  if (!s.summary) state = `<b class="muted">Running ${done} / ${s.total}</b>`;
  else if (s.summary.cancelled) state = '<b class="warn">Cancelled</b>';
  else state = failed ? `<b class="err">${failed} failed</b>` : '<b class="ok">All passed</b>';
  const time = s.summary ? `${s.summary.totalMs} ms` : '-';
  return `<div class="sum"><div>Result${state}</div><div>Passed<b class="ok">${passed}</b></div>` +
    `<div>Failed<b class="${failed ? 'err' : ''}">${failed}</b></div>` + (skipped ? `<div>Skipped<b class="muted">${skipped}</b></div>` : '') + `<div>Total<b>${done} / ${s.total}</b></div>` +
    `<div>Total time<b>${time}</b></div></div>`;
}

export function progressHtml(s: RunnerViewState): string {
  const max = Math.max(1, s.total);
  const value = Math.min(s.results.length, max);
  const failed = s.results.some((r) => !r.passed && !r.skipped);
  const cls = failed ? 'has-fail' : s.summary?.cancelled ? 'cancelled' : 'all-ok';
  return `<progress class="prog ${cls}" value="${value}" max="${max}" aria-label="Run progress">${value} / ${max}</progress>`;
}

/** Run-level banner when any request ran with TLS verification off. Never silent. */
export function tlsBanner(s: RunnerViewState): string {
  const n = s.results.filter((r) => r.warning).length;
  if (!n) return '';
  return `<p class="banner warn tls-off" role="alert">&#9888; TLS certificate verification was OFF for ${n} request${n === 1 ? '' : 's'} in this run (per-request setting). Their traffic could be read or changed on the network.</p>`;
}

/** Body markup (everything inside <body>). */
export function runnerBody(s: RunnerViewState): string {
  const rows = s.results.map((r, i) => resultRow(r, i)).join('');
  const empty = rows ? '' : '<tr><td colspan="6" class="muted">Waiting for first result...</td></tr>';
  return `<div class="head"><h1>${escapeHtml(s.title)}</h1><span class="muted">${s.total} request${s.total === 1 ? '' : 's'} - env</span> ` +
    `<span class="pill">${escapeHtml(s.env ?? 'none')}</span></div>` +
    progressHtml(s) + summaryHtml(s) + tlsBanner(s) +
    `<p class="hint muted">Pass = expected status (Settings tab) or any 2xx, plus every assertion and the time limit (Tests tab).</p>` +
    `<table class="grid r"><thead><tr><th></th><th>#</th><th>Request</th><th>Status</th><th class="num">Time</th><th>Note</th></tr></thead>` +
    `<tbody>${rows}${empty}</tbody></table>`;
}

export function runnerDocument(s: RunnerViewState, cspSource: string, cssHrefs: string[]): string {
  const links = cssHrefs.map((h) => `<link rel="stylesheet" href="${escapeHtml(h)}">`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource};">
${links}<title>Runner</title></head><body>${runnerBody(s)}</body></html>`;
}
