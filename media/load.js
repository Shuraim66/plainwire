// Load test panel webview. Plain JS, no dependencies, no network access.
// The chart is drawn on a <canvas> (no chart library). User data is rendered with textContent only.
// Validation is done by the extension (src/load/profile.ts, same rules as the CLI): every form
// change posts `check`, the reply enables Start and shows the error / high-load warning.
(function () {
  const vscode = acquireVsCodeApi();
  let caps = { maxVus: 1000, warnVus: 100, maxDurationSeconds: 600, maxRps: 1000, maxRequests: 1000000 };
  let info = { title: '', env: null, requests: 0, skipped: 0 };
  // 'websocket': a single WebSocket request; virtual users are connections (src/load/wsEngine.ts).
  let mode = 'http';
  let wsCaps = { minSendIntervalMs: 10, maxSendIntervalMs: 60000, maxConnectsPerSecond: 100, maxMessageBytes: 65536, defaultEchoTimeoutMs: 5000 };
  let running = false;
  let samples = [];
  let report = null;
  let error = '';
  let origins = [];
  let totalS = 10;
  let check = { error: '', warning: '', totalSeconds: 10, pending: true };
  let checkSeq = 0;
  let history = [];
  let compareIds = [];
  // A History run opened in the panel: { id, entry, full }. `live` holds the current run's view meanwhile.
  let viewing = null;
  let live = null;
  let hoverIdx = -1;
  let geom = null;
  const saved = vscode.getState() || {};
  const form = Object.assign({ kind: 'fixed', mode: 'duration', vus: 1, duration: 10, iterations: 100, rampUp: 10, hold: 20, rampDown: 10, baseVus: '', thinkMs: 0, rps: 0, p95: '', wsMessage: null, wsInterval: 1000, wsEcho: false, wsEchoTimeout: 5000 }, saved.form || {});
  const isWs = () => mode === 'websocket';
  const isWsReport = (r) => !!r && r.kind === 'websocket';
  let metric = saved.metric || 'p95';
  const PROFILES = [['fixed', 'Fixed'], ['ramp', 'Ramp up'], ['spike', 'Spike'], ['peak', 'Peak']];
  const METRICS = [['avg', 'Avg'], ['min', 'Min'], ['max', 'Max'], ['p99', '99th'], ['p95', '95th'], ['p90', '90th']];
  const metricLabel = () => (METRICS.find((m) => m[0] === metric) || METRICS[4])[1];
  // Series drawn on the chart: [key, label, css var for the color, axis]
  // VUs own the left axis; req/s is drawn on its own scale (its peak at the top) so neither flattens the other.
  const series = () => (isWs() || (report && isWsReport(report)) || (samples.length && samples[0].received !== undefined)) ? [
    ['vus', 'connections', '--vscode-charts-purple', 'left'],
    ['rps', 'sent msg/s', '--vscode-charts-blue', 'rps'],
    ['recvRate', 'received msg/s', '--vscode-charts-green', 'rps'],
    [metric, metricLabel() + ' ms', '--vscode-charts-orange', 'right'],
    ['errorRate', 'error %', '--vscode-charts-red', 'pct'],
  ] : [
    ['vus', 'VUs', '--vscode-charts-purple', 'left'],
    ['rps', 'req/s', '--vscode-charts-blue', 'rps'],
    [metric, metricLabel() + ' ms', '--vscode-charts-orange', 'right'],
    ['errorRate', 'HTTP error %', '--vscode-charts-red', 'pct'],
    ['failedCheckRate', 'failed check %', '--vscode-charts-yellow', 'pct'],
  ];

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return el;
  }
  const fmt = (n, d) => (Number.isFinite(n) ? n.toFixed(d === undefined ? 0 : d) : '-');
  const persist = () => vscode.setState({ form, metric });

  /** The profile sent to the extension (same shape as LoadProfile in src/load/profile.ts). */
  function profile() {
    const p = { kind: form.kind, vus: Number(form.vus), rps: Number(form.rps) };
    if (form.kind === 'ramp') { p.durationSeconds = Number(form.hold); p.rampUpSeconds = Number(form.rampUp); p.rampDownSeconds = Number(form.rampDown); }
    else p.durationSeconds = Number(form.duration);
    if ((form.kind === 'spike' || form.kind === 'peak') && String(form.baseVus).trim() !== '') p.baseVus = Number(form.baseVus);
    if (form.kind === 'fixed' && form.mode === 'iterations') { p.iterations = Number(form.iterations); p.durationSeconds = caps.maxDurationSeconds; }
    if (isWs()) { delete p.iterations; if (form.kind === 'fixed') p.durationSeconds = Number(form.duration); }
    else if (Number(form.thinkMs)) p.thinkTimeMs = Number(form.thinkMs);
    if (String(form.p95).trim() !== '') p.p95ThresholdMs = Number(form.p95);
    return p;
  }
  /** WebSocket settings sent to the extension (WsLoadSettings in src/load/wsEngine.ts). */
  function wsSettings() {
    return { message: String(form.wsMessage === null ? '' : form.wsMessage), sendIntervalMs: Number(form.wsInterval), expectEcho: !!form.wsEcho, echoTimeoutMs: Number(form.wsEchoTimeout) };
  }
  function requestCheck() {
    check = Object.assign({}, check, { pending: true });
    vscode.postMessage(isWs() ? { type: 'check', seq: ++checkSeq, profile: profile(), ws: wsSettings() } : { type: 'check', seq: ++checkSeq, profile: profile() });
    paintValidation();
  }

  function numField(key, label, help, attrs) {
    return h('label', { class: 'field' }, h('span', null, label),
      h('input', Object.assign({ type: 'number', step: '1', value: String(form[key]), disabled: running, 'aria-label': label,
        oninput: (e) => { form[key] = e.target.value; persist(); requestCheck(); } }, attrs || {})),
      h('small', { class: 'muted' }, help));
  }
  function selectField(label, value, options, onPick, id) {
    return h('label', { class: 'field' }, h('span', null, label),
      h('select', { id, 'aria-label': label, disabled: running, onchange: (e) => onPick(e.target.value) },
        options.map(([v, l]) => { const o = h('option', { value: v }, l); if (v === value) o.selected = true; return o; })),
      h('small', { class: 'muted' }, ''));
  }
  function paintValidation() {
    const el = document.getElementById('val');
    if (el) { el.textContent = check.error; el.hidden = !check.error; }
    const w = document.getElementById('warn');
    if (w) { w.textContent = check.warning; w.hidden = !check.warning; }
    const btn = document.getElementById('start');
    if (btn) btn.disabled = check.pending || !!check.error || running || !info.requests;
    const t = document.getElementById('total');
    if (t) t.textContent = check.error || check.pending ? '' : form.kind === 'fixed' && form.mode === 'iterations' && !isWs() ? `Ends after ${form.iterations} iterations (at most ${caps.maxDurationSeconds / 60} minutes).` : `Runs for ${fmt(check.totalSeconds, 0)} s in total.`;
  }

  function wsProfileFields() {
    const help = `1 to ${caps.maxVus}; above ${caps.warnVus} asks for confirmation`;
    const out = [selectField('Profile', form.kind, PROFILES, (v) => { form.kind = v; persist(); render(); requestCheck(); }, 'profile')];
    if (form.kind === 'fixed') {
      out.push(numField('vus', 'Connections', help, { min: '1', max: String(caps.maxVus) }),
        numField('duration', 'Duration (s)', `1 to ${caps.maxDurationSeconds}`, { min: '1', max: String(caps.maxDurationSeconds) }));
    } else if (form.kind === 'ramp') {
      out.push(numField('vus', 'Target connections', help, { min: '1', max: String(caps.maxVus) }),
        numField('rampUp', 'Ramp-up (s)', '0 connections to target', { min: '0' }),
        numField('hold', 'Hold (s)', 'at target', { min: '0' }),
        numField('rampDown', 'Ramp-down (s)', 'target to 0 (clean close)', { min: '0' }));
    } else {
      out.push(numField('vus', 'Peak connections', help, { min: '1', max: String(caps.maxVus) }),
        numField('baseVus', 'Base connections', 'empty = 10% of peak', { min: '0' }),
        numField('duration', 'Duration (s)', form.kind === 'spike' ? 'base, sudden spike, base' : 'climb, hold at peak, back', { min: '1', max: String(caps.maxDurationSeconds) }));
    }
    out.push(numField('wsInterval', 'Send interval (ms)', `per connection, ${wsCaps.minSendIntervalMs} to ${wsCaps.maxSendIntervalMs}`, { min: String(wsCaps.minSendIntervalMs), max: String(wsCaps.maxSendIntervalMs) }),
      numField('rps', 'Message rate cap (msg/s)', `total; 0 = ${caps.maxRps} (the hard cap)`, { min: '0', max: String(caps.maxRps) }),
      numField('p95', 'p95 threshold (ms)', form.wsEcho ? 'echo latency; empty = no gate' : 'connect time; empty = no gate', { min: '0', step: 'any', placeholder: 'none' }));
    const msg = h('label', { class: 'field wide' }, h('span', null, 'Message template'),
      h('textarea', { id: 'ws-message', rows: '3', class: 'mono', disabled: running, 'aria-label': 'Message template', spellcheck: 'false',
        oninput: (e) => { form.wsMessage = e.target.value; persist(); requestCheck(); } }, String(form.wsMessage === null ? '' : form.wsMessage)),
      h('small', { class: 'muted' }, 'Sent every interval on each connection. {{vars}} from the environment, {{$uuid}}, {{$timestamp}}, {{$randomInt}}, {{$vu}} (connection number), {{$iteration}} (message number on that connection). Empty = connect only.'));
    const echo = h('label', { class: 'field' }, h('span', null, 'Expect echo'),
      h('span', null, h('input', { type: 'checkbox', id: 'ws-echo', checked: !!form.wsEcho, disabled: running, 'aria-label': 'Expect echo',
        onchange: (e) => { form.wsEcho = e.target.checked; persist(); render(); requestCheck(); } }), ' match replies'),
      h('small', { class: 'muted' }, 'A received message equal to (or containing) a sent one is its echo; latency = send to echo.'));
    out.push(msg, echo);
    if (form.wsEcho) out.push(numField('wsEchoTimeout', 'Echo timeout (ms)', 'no echo by then = error', { min: '100', max: '60000' }));
    return out;
  }

  function profileFields() {
    if (isWs()) return wsProfileFields();
    const vusHelp = `1 to ${caps.maxVus}; above ${caps.warnVus} asks for confirmation`;
    const out = [selectField('Profile', form.kind, PROFILES, (v) => { form.kind = v; persist(); render(); requestCheck(); }, 'profile')];
    if (form.kind === 'fixed') {
      out.push(numField('vus', 'Virtual users', vusHelp, { min: '1', max: String(caps.maxVus) }),
        selectField('Run for', form.mode, [['duration', 'Duration'], ['iterations', 'Iterations']], (v) => { form.mode = v; persist(); render(); requestCheck(); }, 'mode'),
        form.mode === 'iterations'
          ? numField('iterations', 'Iterations', 'total loops over the requests, all VUs', { min: '1', max: String(caps.maxRequests) })
          : numField('duration', 'Duration (s)', `1 to ${caps.maxDurationSeconds}`, { min: '1', max: String(caps.maxDurationSeconds) }));
    } else if (form.kind === 'ramp') {
      out.push(numField('vus', 'Target VUs', vusHelp, { min: '1', max: String(caps.maxVus) }),
        numField('rampUp', 'Ramp-up (s)', '0 VUs to target', { min: '0' }),
        numField('hold', 'Hold (s)', 'at target', { min: '0' }),
        numField('rampDown', 'Ramp-down (s)', 'target to 0', { min: '0' }));
    } else {
      out.push(numField('vus', 'Peak VUs', vusHelp, { min: '1', max: String(caps.maxVus) }),
        numField('baseVus', 'Base VUs', 'empty = 10% of peak', { min: '0' }),
        numField('duration', 'Duration (s)', form.kind === 'spike' ? 'base, sudden spike, base' : 'climb, hold at peak, back', { min: '1', max: String(caps.maxDurationSeconds) }));
    }
    out.push(numField('thinkMs', 'Think time (ms)', 'pause after each iteration', { min: '0', max: '60000' }),
      numField('rps', 'Rate cap (req/s)', `0 = none, max ${caps.maxRps}`, { min: '0', max: String(caps.maxRps) }),
      numField('p95', 'p95 threshold (ms)', 'empty = no gate', { min: '0', step: 'any', placeholder: 'none' }));
    return out;
  }

  function card(label, value, cls) {
    return h('div', { class: 'card ' + (cls || '') }, h('div', { class: 'card-v' }, value), h('div', { class: 'card-l muted' }, label));
  }
  function wsCards() {
    if (report) {
      const r = report, w = r.ws || {};
      const out = [
        card('connections', w.peakConnections !== undefined ? `${fmt(w.connectionsOpened)} opened, peak ${fmt(w.peakConnections)}` : w.connectionsOpened !== undefined ? `${fmt(w.connectionsOpened)} opened` : fmt(r.maxVus)),
        card('messages sent', fmt(w.sent !== undefined ? w.sent : r.requests)),
        card('received', w.received === undefined ? '-' : fmt(w.received)),
        card('msg/s sent / recv', w.sentPerSecond === undefined ? fmt(r.rps, 1) : `${fmt(w.sentPerSecond, 1)} / ${fmt(w.receivedPerSecond, 1)}`),
        card('errors', fmt(r.errors), r.errors ? 'bad' : 'ok'),
        card('disconnects', w.disconnects === undefined ? '-' : fmt(w.disconnects), w.disconnects ? 'warn' : 'ok'),
        card(w.expectEcho ? 'echo p95' : 'connect p95', `${fmt(r.latencyMs.p95, 1)} ms`),
      ];
      if (r.summaryOnly && r.thresholdPass !== undefined) out.push(card('p95 gate', r.thresholdPass ? 'PASS' : 'FAIL', r.thresholdPass ? 'ok pass' : 'bad fail'));
      if (r.threshold) out.push(card(`p95 <= ${r.threshold.p95ThresholdMs} ms`, r.threshold.pass ? 'PASS' : 'FAIL', r.threshold.pass ? 'ok pass' : 'bad fail'));
      return out;
    }
    if (!samples.length) return [];
    const last = samples[samples.length - 1];
    const elapsed = Math.max(last.t, 0.001);
    const p95s = samples.map((x) => x.p95).filter((x) => x > 0);
    return [
      card('connections', `${fmt(last.vus)} / ${fmt(last.targetVus)}`),
      card('messages sent', fmt(last.requests)),
      card('received', fmt(last.received)),
      card('msg/s sent / recv', `${fmt(last.requests / elapsed, 1)} / ${fmt((last.received || 0) / elapsed, 1)}`),
      card('errors', fmt(last.errors), last.errors ? 'bad' : 'ok'),
      card('disconnects', fmt(last.disconnects || 0), last.disconnects ? 'warn' : 'ok'),
      card(form.wsEcho ? 'echo p95 (last s)' : 'echo p95', p95s.length ? `${fmt(p95s[p95s.length - 1], 1)} ms` : '-'),
    ];
  }
  function summaryCards() {
    if ((report && isWsReport(report)) || (!report && isWs())) return wsCards();
    if (report) {
      const r = report;
      const out = [
        card('total requests', fmt(r.requests)),
        card('req/s', fmt(r.rps, 1)),
        card('avg response', `${fmt(r.latencyMs.mean, 1)} ms`),
        card('HTTP error rate', `${fmt(r.errorRate * 100, 1)}%`, r.errors ? 'bad' : 'ok'),
        card('failed checks', r.failedCheckRate === undefined ? '-' : `${fmt(r.failedCheckRate * 100, 1)}%`, r.failedChecks ? 'warn' : 'ok'),
        card('p95', `${fmt(r.latencyMs.p95, 1)} ms`),
      ];
      if (r.summaryOnly && r.thresholdPass !== undefined) out.push(card('p95 gate', r.thresholdPass ? 'PASS' : 'FAIL', r.thresholdPass ? 'ok pass' : 'bad fail'));
      if (r.threshold) out.push(card(`p95 <= ${r.threshold.p95ThresholdMs} ms`, r.threshold.pass ? 'PASS' : 'FAIL', r.threshold.pass ? 'ok pass' : 'bad fail'));
      return out;
    }
    if (!samples.length) return [];
    const last = samples[samples.length - 1];
    const elapsed = Math.max(last.t, 0.001);
    // Average response time weighted by the requests of each 1 s bucket.
    let n = 0, wsum = 0, prev = 0;
    for (const s of samples) { const k = s.requests - prev; prev = s.requests; if (k > 0 && Number.isFinite(s.avg)) { n += k; wsum += s.avg * k; } }
    return [
      card('total requests', fmt(last.requests)),
      card('req/s', fmt(last.requests / elapsed, 1)),
      card('avg response', n ? `${fmt(wsum / n, 1)} ms` : '-'),
      card('HTTP error rate', last.requests ? `${fmt((last.errors / last.requests) * 100, 1)}%` : '0.0%', last.errors ? 'bad' : 'ok'),
      card('failed checks', last.requests ? `${fmt(((last.failedChecks || 0) / last.requests) * 100, 1)}%` : '0.0%', last.failedChecks ? 'warn' : 'ok'),
      card('VUs', `${fmt(last.vus)} / ${fmt(last.targetVus)}`),
    ];
  }

  function cssVar(name, fallback) {
    const v = getComputedStyle(document.body).getPropertyValue(name).trim();
    return v || fallback;
  }
  function drawChart() {
    const canvas = document.getElementById('chart');
    if (!canvas || !canvas.getContext) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 600;
    const hgt = canvas.clientHeight || 220;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hgt * dpr);
    const pad = { l: 44, r: 52, t: 10, b: 22 };
    const pw = w - pad.l - pad.r;
    const ph = hgt - pad.t - pad.b;
    const tMax = Math.max(totalS, samples.length ? samples[samples.length - 1].t : 1);
    geom = { padL: pad.l, pw, tMax, top: pad.t, ph };
    const ctx = canvas.getContext('2d');
    if (!ctx) { paintTip(); return; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, hgt);
    const fg = cssVar('--vscode-foreground', '#ccc');
    const grid = cssVar('--vscode-editorWidget-border', 'rgba(128,128,128,0.35)');
    const maxOf = (keys) => Math.max(1, ...samples.flatMap((s) => keys.map((k) => s[k] || 0)));
    const leftMax = niceMax(Math.max(maxOf(['vus']), ...samples.map((s) => s.targetVus || 0)));
    const rpsMax = niceMax(maxOf(['rps', 'recvRate']));
    const rightMax = niceMax(maxOf([metric]));
    ctx.font = '10px ' + cssVar('--vscode-font-family', 'sans-serif');
    ctx.strokeStyle = grid;
    ctx.fillStyle = fg;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + ph - (ph * i) / 4;
      ctx.globalAlpha = 0.5;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + pw, y); ctx.stroke();
      ctx.globalAlpha = 0.8;
      ctx.textAlign = 'right'; ctx.fillText(fmt((leftMax * i) / 4), pad.l - 4, y + 3);
      ctx.textAlign = 'left'; ctx.fillText(fmt((rightMax * i) / 4) + 'ms', pad.l + pw + 4, y + 3);
    }
    ctx.globalAlpha = 0.8;
    ctx.textAlign = 'center';
    for (let i = 0; i <= 5; i++) ctx.fillText(fmt((tMax * i) / 5) + 's', pad.l + (pw * i) / 5, hgt - 6);
    ctx.globalAlpha = 1;
    const x = (t) => pad.l + (pw * t) / tMax;
    for (const [key, , color, axis] of series()) {
      if (samples.length < 1) break;
      const max = axis === 'left' ? leftMax : axis === 'right' ? rightMax : axis === 'rps' ? rpsMax : 1;
      ctx.strokeStyle = cssVar(color, '#888');
      ctx.lineWidth = 1.6;
      if (axis === 'pct') ctx.setLineDash(key === 'failedCheckRate' ? [1, 3] : [4, 3]); else ctx.setLineDash([]);
      ctx.beginPath();
      samples.forEach((s, i) => {
        const y = pad.t + ph - ph * Math.min(1, (s[key] || 0) / max);
        if (i === 0) ctx.moveTo(x(s.t), y); else ctx.lineTo(x(s.t), y);
      });
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.8;
    ctx.fillStyle = fg;
    ctx.textAlign = 'left';
    ctx.fillText('VUs', 2, pad.t + 8);
    ctx.textAlign = 'right';
    ctx.fillText('ms', w - 2, pad.t + 8);
    ctx.globalAlpha = 1;
    if (hoverIdx >= 0 && samples[hoverIdx]) {
      const hx = x(samples[hoverIdx].t);
      ctx.strokeStyle = fg; ctx.globalAlpha = 0.5; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(hx, pad.t); ctx.lineTo(hx, pad.t + ph); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    paintTip();
  }
  /** Values of the hovered second, shown in a text-only tooltip next to the cursor line. */
  function tipLines(s) {
    if (s.received !== undefined) return [`t = ${fmt(s.t, 0)} s`, `connections ${fmt(s.vus)} / ${fmt(s.targetVus)}`, `sent ${fmt(s.rps, 1)} msg/s`, `received ${fmt(s.recvRate, 1)} msg/s`,
      `${metricLabel()} ${fmt(s[metric], 1)} ms`, `errors ${fmt((s.errorRate || 0) * 100, 1)}%`, `total sent ${fmt(s.requests)}, received ${fmt(s.received)}`, `disconnects ${fmt(s.disconnects || 0)}`];
    return [`t = ${fmt(s.t, 0)} s`, `VUs ${fmt(s.vus)}${s.targetVus !== undefined ? ' / ' + fmt(s.targetVus) : ''}`, `req/s ${fmt(s.rps, 1)}`,
      `${metricLabel()} ${fmt(s[metric], 1)} ms`, `HTTP errors ${fmt((s.errorRate || 0) * 100, 1)}%`, `failed checks ${fmt((s.failedCheckRate || 0) * 100, 1)}%`, `total ${fmt(s.requests)}`];
  }
  function paintTip() {
    const tip = document.getElementById('chart-tip');
    if (!tip) return;
    const s = samples[hoverIdx];
    if (hoverIdx < 0 || !s || !geom) { tip.hidden = true; return; }
    tip.replaceChildren(...tipLines(s).map((l) => h('div', null, l)));
    tip.hidden = false;
    const canvas = document.getElementById('chart');
    const cx = geom.padL + (geom.pw * s.t) / geom.tMax;
    const left = cx + 12 + 150 > (canvas ? canvas.clientWidth : 600) ? cx - 162 : cx + 12;
    tip.style.left = Math.max(0, left) + 'px';
    tip.style.top = (geom.top + 4) + 'px';
  }
  function onChartMove(ev) {
    if (!geom || !samples.length) return;
    const rect = ev.target.getBoundingClientRect();
    const t = ((ev.clientX - rect.left - geom.padL) / geom.pw) * geom.tMax;
    let best = 0;
    samples.forEach((s, i) => { if (Math.abs(s.t - t) < Math.abs(samples[best].t - t)) best = i; });
    if (best !== hoverIdx) { hoverIdx = best; drawChart(); }
  }
  function niceMax(v) {
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }

  function chartBox() {
    const pick = h('select', { id: 'metric', 'aria-label': 'Latency metric', onchange: (e) => { metric = e.target.value; persist(); render(); } },
      METRICS.map(([v, l]) => { const o = h('option', { value: v }, l); if (v === metric) o.selected = true; return o; }));
    const legend = h('div', { class: 'legend' }, h('label', { class: 'lg' }, 'Latency ', pick), series().map(([, label, color, axis]) =>
      h('span', { class: 'lg', title: axis === 'left' ? 'left axis (VUs)' : axis === 'right' ? 'right axis (ms)' : axis === 'rps' ? 'own scale: the highest req/s is at the top; hover for values' : 'dashed: 0 to 100% of the chart height' },
        h('i', { class: 'sw', 'data-color': color }), label)));
    return h('div', { class: 'chart-box' }, legend,
      h('div', { class: 'chart-wrap' },
        h('canvas', { id: 'chart', role: 'img', 'aria-label': isWs() ? `Connections, sent and received messages per second, ${metricLabel()} latency and error rate over time` : `VUs, requests per second, ${metricLabel()} latency, HTTP error rate and failed-check rate over time`, onmousemove: onChartMove, onmouseleave: () => { hoverIdx = -1; drawChart(); } }),
        h('div', { id: 'chart-tip', class: 'chart-tip', role: 'status', hidden: true })),
      h('div', { class: 'muted small' }, 'Hover the chart for the values of each second.'));
  }

  function render() {
    const app = document.getElementById('app');
    const head = h('div', { class: 'head' },
      h('h2', null, 'Load test: ', info.title),
      isWs() ? h('div', { class: 'muted' }, `WebSocket request: virtual users are connections | env ${info.env || 'none'}`) : h('div', { class: 'muted' }, `${info.requests} HTTP request${info.requests === 1 ? '' : 's'}${info.skipped ? `, ${info.skipped} skipped (streaming or unreadable)` : ''} | env ${info.env || 'none'}`));
    const controls = h('div', { class: 'controls' }, profileFields());
    const actions = h('div', { class: 'actions' },
      running
        ? h('button', { class: 'btn stop', id: 'stop', onclick: () => vscode.postMessage({ type: 'stop' }) }, 'Stop')
        : h('button', { class: 'btn', id: 'start', disabled: true, onclick: start }, samples.length ? 'Run again' : 'Start'),
      h('span', { id: 'total', class: 'muted small' }));
    const note = isWs() ? h('p', { class: 'muted small' },
      `Each connection sends the message template every interval; the profile sets how many connections are open over time (opened at most ${wsCaps.maxConnectsPerSecond} a second, closed with code 1000 when the profile drops or the run ends; Stop closes them all cleanly). Loopback hosts run directly; any other host asks for confirmation that you own it or may load-test it, and more than ${caps.warnVus} connections always asks. Caps: ${caps.maxVus} connections, 10 minutes, ${caps.maxRps} msg/s in total, 1,000,000 messages. Socket.IO and gRPC load tests are not supported.`)
      : h('p', { class: 'muted small' },
      `Each VU runs the requests in order, in a loop; the profile sets how many VUs run over time. Live numbers update every second. Loopback hosts run directly; any other host asks for confirmation that you own it or may load-test it, and more than ${caps.warnVus} VUs always asks. Same caps as the CLI (plainwire load): ${caps.maxVus} VUs, 10 minutes, ${caps.maxRps} req/s, 1,000,000 requests. The run is pinned to the confirmed hosts and redirects are not followed.`);
    const parts = [head, controls,
      h('div', { id: 'val', class: 'err', hidden: true }),
      h('div', { id: 'warn', class: 'warnbox', role: 'alert', hidden: true }),
      actions,
      note,
      error ? h('div', { class: 'error-box' }, error) : null,
      running ? h('p', { class: 'muted' }, `Running against ${origins.join(', ')}...`) : null,
      viewing ? h('div', { class: 'viewing', id: 'viewing', role: 'status' },
        h('span', null, `Saved run: ${viewing.entry.title} | ${when(viewing.entry.at)} | env ${viewing.entry.env || 'none'}`),
        h('button', { class: 'btn2', id: 'hist-back', onclick: closeSaved }, live && (live.samples.length || live.report) ? 'Back to current run' : 'Close')) : null,
      h('div', { class: 'cards' }, summaryCards()),
      samples.length || running ? chartBox() : null,
      report ? reportDetails(report) : null,
      historyBox()];
    // replaceChildren() turns null into a literal "null" text node: drop absent parts.
    app.replaceChildren(...parts.filter(Boolean));
    for (const sw of app.querySelectorAll('.sw')) sw.style.background = cssVar(sw.getAttribute('data-color'), '#888');
    paintValidation();
    drawChart();
  }

  function wsDetails(r) {
    const w = r.ws || {};
    const c = w.connectMs, e = w.echoMs;
    const status = Object.entries(r.status || {}).sort();
    const lat = (l) => `min ${fmt(l.min, 1)} / avg ${fmt(l.mean, 1)} / p90 ${fmt(l.p90, 1)} / p95 ${fmt(l.p95, 1)} / p99 ${fmt(l.p99, 1)} / max ${fmt(l.max, 1)} ms`;
    return h('div', { class: 'details', id: 'ws-details' },
      h('p', { class: 'muted' }, `${profileName(r.profile)}, up to ${r.maxVus || r.vus} connections for ${fmt(r.durationSeconds, 1)} s, one message every ${fmt(w.sendIntervalMs)} ms per connection${r.targetRps ? `, cap ${r.targetRps} msg/s` : ''}.`,
        r.stoppedByUser ? ' Stopped early.' : '', r.stoppedAtRequestCap ? ' Stopped at the 1,000,000 message cap.' : '', w.rateSkipped ? ` ${fmt(w.rateSkipped)} sends skipped by the rate cap.` : '', w.connectFailures ? ` ${fmt(w.connectFailures)} connection attempts failed.` : ''),
      c ? h('p', { class: 'muted' }, 'Connect time: ' + lat(c)) : null,
      e ? h('p', { class: 'muted' }, `Echo latency (${fmt(w.echoMatched)} matched, ${fmt(w.echoTimeouts)} timed out): ` + lat(e)) : h('p', { class: 'muted small' }, 'Echo matching was off: latency is the connect time.'),
      r.threshold ? h('p', { class: 'threshold ' + (r.threshold.pass ? 'pass' : 'fail') }, r.threshold.pass
        ? `PASS: p95 ${fmt(r.threshold.p95Ms, 1)} ms <= ${r.threshold.p95ThresholdMs} ms`
        : `FAIL: p95 ${fmt(r.threshold.p95Ms, 1)} ms > ${r.threshold.p95ThresholdMs} ms`) : null,
      status.length ? h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', null, 'Close / failure'), h('th', null, 'Count'))),
        h('tbody', null, status.map(([k, n]) => h('tr', null, h('td', { class: 'mono' }, k), h('td', null, String(n)))))) : null,
      r.topErrors && r.topErrors.length ? h('div', null, h('h3', null, 'Top errors'),
        h('table', { class: 'grid' }, h('tbody', null, r.topErrors.map((x) => h('tr', null, h('td', null, String(x.count)), h('td', { class: 'mono' }, x.reason)))))) : null,
      h('p', { class: 'muted small' }, 'Errors: failed connections, failed sends and echo timeouts. Disconnects: connections closed by the server or the network (not by this test).'));
  }
  function reportDetails(r) {
    if (!r.summaryOnly && isWsReport(r)) return wsDetails(r);
    if (r.summaryOnly) return h('div', { class: 'details' }, h('p', { class: 'muted', id: 'summary-only' }, 'Only the summary was saved for this run (saved by an older version, or older than the 20 newest runs), so the chart, per-request table, status counts and top errors are not available.'));
    const status = Object.entries(r.status || {}).sort();
    const per = r.perRequest || [];
    return h('div', { class: 'details' },
      h('p', { class: 'muted' }, `${profileName(r.profile)}, up to ${r.maxVus || r.vus} VUs for ${fmt(r.durationSeconds, 1)} s, ${fmt(r.iterations || 0)} iterations${r.targetRps ? `, cap ${r.targetRps} req/s` : ''}. Latency min ${fmt(r.latencyMs.min, 1)} / p90 ${fmt(r.latencyMs.p90, 1)} / p99 ${fmt(r.latencyMs.p99, 1)} / max ${fmt(r.latencyMs.max, 1)} ms.`,
        r.stoppedByUser ? ' Stopped early.' : '', r.stoppedAtRequestCap ? ' Stopped at the 1,000,000 request cap.' : '', r.skipped ? ` ${r.skipped} skipped.` : ''),
      r.threshold ? h('p', { class: 'threshold ' + (r.threshold.pass ? 'pass' : 'fail') }, r.threshold.pass
        ? `PASS: p95 ${fmt(r.threshold.p95Ms, 1)} ms <= ${r.threshold.p95ThresholdMs} ms`
        : `FAIL: p95 ${fmt(r.threshold.p95Ms, 1)} ms > ${r.threshold.p95ThresholdMs} ms${r.requests ? '' : ' (no requests completed)'}`) : null,
      per.length ? h('div', null, h('h3', null, 'Per request'),
        h('table', { class: 'grid per-request' },
          h('thead', null, h('tr', null, ['Request', 'Total', 'req/s', 'Avg ms', 'Min ms', 'Max ms', '90th ms', 'HTTP error %', 'Failed check %'].map((x) => h('th', null, x)))),
          h('tbody', null, per.map((p) => h('tr', null,
            h('td', { class: 'mono' }, p.name), h('td', null, fmt(p.requests)), h('td', null, fmt(p.rps, 1)),
            h('td', null, fmt(p.latencyMs.mean, 1)), h('td', null, fmt(p.latencyMs.min, 1)), h('td', null, fmt(p.latencyMs.max, 1)),
            h('td', null, fmt(p.latencyMs.p90, 1)), h('td', { class: p.errors ? 'err' : '' }, fmt(p.errorRate * 100, 1)),
            h('td', { class: p.failedChecks ? 'warn' : '' }, p.failedCheckRate === undefined ? '-' : fmt(p.failedCheckRate * 100, 1))))))) : null,
      status.length ? h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', null, 'Status'), h('th', null, 'Count'))),
        h('tbody', null, status.map(([k, n]) => h('tr', null, h('td', { class: 'mono' }, k), h('td', null, String(n)))))) : null,
      r.topErrors && r.topErrors.length ? h('div', null, h('h3', null, 'Top errors'),
        h('table', { class: 'grid' }, h('tbody', null, r.topErrors.map((e) => h('tr', null, h('td', null, String(e.count)),
          h('td', null, e.kind === 'check' ? 'failed check' : e.kind === 'http' ? 'HTTP error' : ''), h('td', { class: 'mono' }, e.reason)))))) : null,
      h('p', { class: 'muted small' }, 'HTTP error: network error, not sent, or an unexpected status (expect.status, else 2xx). Failed check: the status was fine but an assertion, capture or script test failed. Both would fail in a collection run; they are counted apart.'));
  }
  const pct = (n) => `${fmt(n * 100, 1)}%`;
  const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString(); };
  function historyBox() {
    if (!history.length) return h('div', { class: 'history' }, h('h3', null, 'History'), h('p', { class: 'muted small' }, 'Finished runs are saved here (in VS Code workspace storage, not in your repo) so you can compare them.'));
    const sel = history.filter((e) => compareIds.includes(e.id));
    const toggle = (id, on) => { compareIds = on ? [...compareIds.filter((x) => x !== id), id].slice(-4) : compareIds.filter((x) => x !== id); render(); };
    const open = (e) => {
      if (running) return;
      vscode.postMessage({ type: 'openHistory', id: e.id });
    };
    const rows = history.map((e) => h('tr', {
      class: 'hist-row' + (viewing && viewing.id === e.id ? ' selected' : ''), tabindex: running ? null : '0', 'data-id': e.id,
      'aria-label': `Open run ${when(e.at)}`,
      title: running ? 'Available when the current run ends' : e.hasDetail === false ? 'Open this run (summary only)' : 'Open this run: chart, per-request table, status counts, top errors',
      onclick: (ev) => { if (!(ev.target instanceof HTMLInputElement)) open(e); },
      onkeydown: (ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && !(ev.target instanceof HTMLInputElement)) { ev.preventDefault(); open(e); } },
    },
      h('td', null, h('input', { type: 'checkbox', 'aria-label': `Compare run ${when(e.at)}`, checked: compareIds.includes(e.id), onchange: (ev) => toggle(e.id, ev.target.checked) })),
      h('td', null, when(e.at)), h('td', { class: 'mono' }, e.title), h('td', null, e.kind === 'websocket' ? `WebSocket: ${profileName(e.profile)}, ${fmt(e.maxVus)} connections, ${fmt(e.durationSeconds, 0)} s` : `${profileName(e.profile)}, ${fmt(e.maxVus)} VUs, ${fmt(e.durationSeconds, 0)} s`),
      h('td', null, fmt(e.requests)), h('td', null, fmt(e.rps, 1)), h('td', null, fmt(e.latencyMs.mean, 1)), h('td', null, fmt(e.latencyMs.p95, 1)),
      h('td', { class: e.errorRate ? 'err' : '' }, pct(e.errorRate)), h('td', { class: e.failedCheckRate ? 'warn' : '' }, e.failedCheckRate === undefined ? '-' : pct(e.failedCheckRate)), h('td', null, e.thresholdPass === undefined ? '' : e.thresholdPass ? 'PASS' : 'FAIL')));
    return h('div', { class: 'history' },
      h('h3', null, 'History'),
      h('p', { class: 'muted small' }, 'Click a run to open its chart and tables. Tick up to 4 runs to compare them side by side.'),
      h('table', { class: 'grid per-request history-table' },
        h('thead', null, h('tr', null, ['', 'When', 'Target', 'Profile', 'Requests / msgs', 'req/s, msg/s', 'Avg ms', 'p95 ms', 'HTTP errors', 'Failed checks', 'p95 gate'].map((x) => h('th', null, x)))),
        h('tbody', null, rows)),
      h('div', { class: 'actions' },
        h('button', { class: 'btn2', id: 'hist-delete', disabled: !compareIds.length, onclick: () => { vscode.postMessage({ type: 'deleteHistory', ids: compareIds }); compareIds = []; } }, 'Delete selected'),
        h('button', { class: 'btn2', id: 'hist-clear', onclick: () => { vscode.postMessage({ type: 'deleteHistory', all: true }); compareIds = []; } }, 'Clear history')),
      sel.length >= 2 ? compareTable(sel) : null);
  }
  function compareTable(sel) {
    const base = sel[0];
    const delta = (v, b, lowerIsBetter) => {
      if (!Number.isFinite(v) || !Number.isFinite(b) || b === 0 || v === b) return '';
      const d = ((v - b) / b) * 100;
      return ` (${d > 0 ? '+' : ''}${fmt(d, 0)}%${(d < 0) === lowerIsBetter ? ' better' : ' worse'})`;
    };
    const metrics = [
      ['Kind', (e) => (e.kind === 'websocket' ? 'WebSocket' : 'HTTP'), null],
      ['Requests / messages sent', (e) => fmt(e.requests), null],
      ['Received (WebSocket)', (e) => (e.ws ? fmt(e.ws.received) : '-'), null],
      ['Disconnects (WebSocket)', (e) => (e.ws ? fmt(e.ws.disconnects) : '-'), (e) => [e.ws ? e.ws.disconnects : NaN, true]],
      ['req/s or msg/s', (e) => fmt(e.rps, 1), (e) => [e.rps, false]],
      ['Avg ms', (e) => fmt(e.latencyMs.mean, 1), (e) => [e.latencyMs.mean, true]],
      ['p90 ms', (e) => fmt(e.latencyMs.p90, 1), (e) => [e.latencyMs.p90, true]],
      ['p95 ms', (e) => fmt(e.latencyMs.p95, 1), (e) => [e.latencyMs.p95, true]],
      ['p99 ms', (e) => fmt(e.latencyMs.p99, 1), (e) => [e.latencyMs.p99, true]],
      ['Max ms', (e) => fmt(e.latencyMs.max, 1), (e) => [e.latencyMs.max, true]],
      ['HTTP errors', (e) => pct(e.errorRate), (e) => [e.errorRate, true]],
      ['Failed checks', (e) => (e.failedCheckRate === undefined ? '-' : pct(e.failedCheckRate)), (e) => [e.failedCheckRate, true]],
    ];
    return h('div', { class: 'compare' }, h('h3', null, 'Compare'),
      h('table', { class: 'grid per-request', id: 'compare' },
        h('thead', null, h('tr', null, h('th', null, ''), sel.map((e, i) => h('th', null, `${i === 0 ? 'Base: ' : ''}${when(e.at)}`)))),
        h('tbody', null, metrics.map(([label, show, num]) => h('tr', null, h('td', null, label),
          sel.map((e, i) => h('td', null, show(e) + (i && num ? delta(num(e)[0], num(base)[0], num(e)[1]) : ''))))))));
  }
  /** Show a saved run (or its summary) in place of the current one. */
  function showSaved(entry, detail) {
    if (running || !entry || typeof entry !== 'object') return;
    if (!viewing) live = { samples, report, totalS };
    const d = detail && typeof detail === 'object' && detail.report && Array.isArray(detail.samples) ? detail : null;
    if (d) {
      samples = d.samples.filter((x) => x && typeof x === 'object');
      report = d.report;
    } else {
      samples = [];
      const n = Number(entry.requests) || 0;
      report = { summaryOnly: true, requests: n, rps: entry.rps, latencyMs: Object.assign({}, entry.latencyMs), errorRate: entry.errorRate, failedCheckRate: entry.failedCheckRate,
        errors: Math.round((entry.errorRate || 0) * n), failedChecks: Math.round((entry.failedCheckRate || 0) * n), thresholdPass: entry.thresholdPass,
        profile: entry.profile, maxVus: entry.maxVus, durationSeconds: entry.durationSeconds, stoppedByUser: entry.stoppedByUser };
      if (entry.kind === 'websocket') { report.kind = 'websocket'; const w = entry.ws || {}; report.ws = { connectionsOpened: w.connections, received: w.received, disconnects: w.disconnects, expectEcho: w.expectEcho, sent: n }; }
    }
    totalS = samples.length ? samples[samples.length - 1].t : Number(entry.durationSeconds) || 10;
    viewing = { id: String(entry.id), entry, full: !!d };
    hoverIdx = -1;
    error = '';
    render();
  }
  function closeSaved() {
    if (!viewing) return;
    viewing = null;
    if (live) { samples = live.samples; report = live.report; totalS = live.totalS; }
    live = null;
    hoverIdx = -1;
    render();
  }
  const profileName = (k) => (PROFILES.find((p) => p[0] === k) || ['', 'Fixed'])[1];

  function start() {
    if (check.pending || check.error || running) return;
    error = '';
    vscode.postMessage(isWs() ? { type: 'start', profile: profile(), ws: wsSettings() } : { type: 'start', profile: profile() });
  }

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'init':
        info = { title: String(m.title || ''), env: m.env, requests: m.requests | 0, skipped: m.skipped | 0 };
        if (m.caps) caps = Object.assign({}, caps, m.caps);
        mode = m.mode === 'websocket' ? 'websocket' : 'http';
        if (m.wsCaps) wsCaps = Object.assign({}, wsCaps, m.wsCaps);
        if (isWs() && form.wsMessage === null) form.wsMessage = String(m.defaultMessage || '');
        render();
        requestCheck();
        break;
      case 'checked':
        if (m.seq !== checkSeq) break; // an older answer
        check = { error: String(m.error || ''), warning: String(m.warning || ''), totalSeconds: Number(m.totalSeconds) || 0, pending: false };
        paintValidation();
        break;
      case 'started':
        viewing = null; live = null;
        running = true; samples = []; report = null; error = ''; totalS = Number(m.totalSeconds) || 10;
        origins = Array.isArray(m.origins) ? m.origins.map(String) : [];
        render();
        break;
      case 'sample':
        if (m.sample && typeof m.sample === 'object') { samples.push(m.sample); render(); }
        break;
      case 'history':
        history = Array.isArray(m.entries) ? m.entries.filter((e) => e && typeof e === 'object' && e.latencyMs) : [];
        compareIds = compareIds.filter((id) => history.some((e) => e.id === id));
        if (viewing && !history.some((e) => e.id === viewing.id)) { closeSaved(); break; }
        render();
        break;
      case 'historyDetail':
        showSaved(m.entry, m.detail);
        break;
      case 'report':
        running = false; report = m.report; render();
        break;
      case 'error':
        running = false; error = String(m.message || 'Error'); render();
        break;
    }
  });
  window.addEventListener('resize', drawChart);
  render();
  vscode.postMessage({ type: 'ready' });
})();
