// Load test panel webview. Plain JS, no dependencies, no network access.
// The chart is drawn on a <canvas> (no chart library). User data is rendered with textContent only.
(function () {
  const vscode = acquireVsCodeApi();
  let caps = { maxVus: 100, maxDurationSeconds: 600, maxRps: 1000 };
  let info = { title: '', env: null, requests: 0, skipped: 0 };
  let running = false;
  let samples = [];
  let report = null;
  let error = '';
  let origins = [];
  let durationS = 10;
  const form = { vus: 1, duration: 10, rps: 0 };
  // Series drawn on the chart: [key, label, css var for the color, axis]
  const SERIES = [
    ['vus', 'VUs', '--vscode-charts-purple', 'left'],
    ['rps', 'req/s', '--vscode-charts-blue', 'left'],
    ['p50', 'p50 ms', '--vscode-charts-green', 'right'],
    ['p95', 'p95 ms', '--vscode-charts-orange', 'right'],
    ['errorRate', 'error %', '--vscode-charts-red', 'pct'],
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

  function numField(key, label, min, max, help) {
    return h('label', { class: 'field' }, h('span', null, label),
      h('input', { type: 'number', min: String(min), max: String(max), step: '1', value: String(form[key]), disabled: running, 'aria-label': label,
        oninput: (e) => { form[key] = Number(e.target.value); paintValidation(); } }),
      h('small', { class: 'muted' }, help));
  }
  function validation() {
    if (!Number.isInteger(form.vus) || form.vus < 1 || form.vus > caps.maxVus) return `VUs must be 1 to ${caps.maxVus}`;
    if (!(form.duration >= 1 && form.duration <= caps.maxDurationSeconds)) return `Duration must be 1 to ${caps.maxDurationSeconds} seconds (10 minutes)`;
    if (!Number.isInteger(form.rps) || form.rps < 0 || form.rps > caps.maxRps) return `Rate cap must be 0 (no cap) to ${caps.maxRps}`;
    return '';
  }
  function paintValidation() {
    const v = validation();
    const el = document.getElementById('val');
    if (el) { el.textContent = v; el.hidden = !v; }
    const btn = document.getElementById('start');
    if (btn) btn.disabled = !!v || running || !info.requests;
  }

  function card(label, value, cls) {
    return h('div', { class: 'card ' + (cls || '') }, h('div', { class: 'card-v' }, value), h('div', { class: 'card-l muted' }, label));
  }
  function liveTotals() {
    const last = samples[samples.length - 1];
    if (report) {
      const r = report;
      return [
        card('requests', fmt(r.requests)),
        card('errors', `${fmt(r.errorRate * 100, 1)}%`, r.errors ? 'bad' : 'ok'),
        card('p50', `${fmt(r.latencyMs.p50, 1)} ms`),
        card('p95', `${fmt(r.latencyMs.p95, 1)} ms`),
        card('p99', `${fmt(r.latencyMs.p99, 1)} ms`),
        card('avg req/s', fmt(r.rps, 1)),
      ];
    }
    if (!last) return [];
    const elapsed = Math.max(last.t, 0.001);
    return [
      card('requests', fmt(last.requests)),
      card('errors', last.requests ? `${fmt((last.errors / last.requests) * 100, 1)}%` : '0%', last.errors ? 'bad' : 'ok'),
      card('p50 (last 1 s)', `${fmt(last.p50, 1)} ms`),
      card('p95 (last 1 s)', `${fmt(last.p95, 1)} ms`),
      card('VUs', fmt(last.vus)),
      card('avg req/s', fmt(last.requests / elapsed, 1)),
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
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, hgt);
    const fg = cssVar('--vscode-foreground', '#ccc');
    const grid = cssVar('--vscode-editorWidget-border', 'rgba(128,128,128,0.35)');
    const pad = { l: 44, r: 52, t: 10, b: 22 };
    const pw = w - pad.l - pad.r;
    const ph = hgt - pad.t - pad.b;
    const tMax = Math.max(durationS, samples.length ? samples[samples.length - 1].t : 1);
    const maxOf = (keys) => Math.max(1, ...samples.flatMap((s) => keys.map((k) => s[k] || 0)));
    const leftMax = niceMax(maxOf(['vus', 'rps']));
    const rightMax = niceMax(maxOf(['p50', 'p95']));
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
    for (const [key, , color, axis] of SERIES) {
      if (samples.length < 1) break;
      const max = axis === 'left' ? leftMax : axis === 'right' ? rightMax : 1;
      ctx.strokeStyle = cssVar(color, '#888');
      ctx.lineWidth = 1.6;
      if (axis === 'pct') ctx.setLineDash([4, 3]); else ctx.setLineDash([]);
      ctx.beginPath();
      samples.forEach((s, i) => {
        const y = pad.t + ph - ph * Math.min(1, (s[key] || 0) / max);
        if (i === 0) ctx.moveTo(x(s.t), y); else ctx.lineTo(x(s.t), y);
      });
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  function niceMax(v) {
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }

  function legend() {
    return h('div', { class: 'legend' }, SERIES.map(([, label, color, axis]) =>
      h('span', { class: 'lg', title: axis === 'left' ? 'left axis' : axis === 'right' ? 'right axis (ms)' : 'dashed: 0 to 100% of the chart height' },
        h('i', { class: 'sw', 'data-color': color }), label)));
  }

  function render() {
    const app = document.getElementById('app');
    const v = validation();
    const head = h('div', { class: 'head' },
      h('h2', null, 'Load test: ', info.title),
      h('div', { class: 'muted' }, `${info.requests} HTTP request${info.requests === 1 ? '' : 's'}${info.skipped ? `, ${info.skipped} skipped (streaming or unreadable)` : ''} | env ${info.env || 'none'}`));
    const controls = h('div', { class: 'controls' },
      numField('vus', 'Virtual users', 1, caps.maxVus, `1 to ${caps.maxVus}`),
      numField('duration', 'Duration (s)', 1, caps.maxDurationSeconds, `1 to ${caps.maxDurationSeconds}`),
      numField('rps', 'Rate cap (req/s)', 0, caps.maxRps, `0 = none, max ${caps.maxRps}`),
      running
        ? h('button', { class: 'btn stop', id: 'stop', onclick: () => vscode.postMessage({ type: 'stop' }) }, 'Stop')
        : h('button', { class: 'btn', id: 'start', disabled: !!v || !info.requests, onclick: start }, samples.length ? 'Run again' : 'Start'));
    const note = h('p', { class: 'muted small' },
      'Each VU runs the requests in order, in a loop, until the time is up. Loopback hosts run directly; any other host asks for confirmation that you own it or may load-test it. Same caps as the CLI (plainwire load): 100 VUs, 10 minutes, 1000 req/s, 1,000,000 requests. The run is pinned to the confirmed hosts and redirects are not followed.');
    const val = h('div', { id: 'val', class: 'err', hidden: !v }, v);
    const errBox = h('div', { class: 'error-box', hidden: !error }, error);
    const status = running ? h('p', { class: 'muted' }, `Running against ${origins.join(', ')}...`) : null;
    const cards = h('div', { class: 'cards' }, liveTotals());
    const chartBox = samples.length || running
      ? h('div', { class: 'chart-box' }, legend(), h('canvas', { id: 'chart', role: 'img', 'aria-label': 'VUs, requests per second, latency p50 and p95, and error rate over time' }))
      : null;
    const extra = report ? reportDetails(report) : null;
    // replaceChildren() turns null into a literal "null" text node: drop absent parts.
    app.replaceChildren(...[head, controls, val, note, errBox, status, cards, chartBox, extra].filter(Boolean));
    for (const sw of app.querySelectorAll('.sw')) sw.style.background = cssVar(sw.getAttribute('data-color'), '#888');
    drawChart();
  }

  function reportDetails(r) {
    const status = Object.entries(r.status || {}).sort();
    return h('div', { class: 'details' },
      h('p', { class: 'muted' }, `${r.vus} VUs for ${fmt(r.durationSeconds, 1)} s${r.targetRps ? `, cap ${r.targetRps} req/s` : ''}. Latency min ${fmt(r.latencyMs.min, 1)} / mean ${fmt(r.latencyMs.mean, 1)} / max ${fmt(r.latencyMs.max, 1)} ms.`,
        r.stoppedByUser ? ' Stopped early.' : '', r.stoppedAtRequestCap ? ' Stopped at the 1,000,000 request cap.' : '', r.skipped ? ` ${r.skipped} skipped.` : ''),
      status.length ? h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', null, 'Status'), h('th', null, 'Count'))),
        h('tbody', null, status.map(([k, n]) => h('tr', null, h('td', { class: 'mono' }, k), h('td', null, String(n)))))) : null,
      r.topErrors && r.topErrors.length ? h('div', null, h('h3', null, 'Top errors'),
        h('table', { class: 'grid' }, h('tbody', null, r.topErrors.map((e) => h('tr', null, h('td', null, String(e.count)), h('td', { class: 'mono' }, e.reason)))))) : null,
      h('p', { class: 'muted small' }, 'A request counts as an error when it would fail in a collection run: network error, unexpected status, or a failed assertion.'));
  }

  function start() {
    if (validation() || running) return;
    error = '';
    vscode.postMessage({ type: 'start', vus: form.vus, duration: form.duration, rps: form.rps });
  }

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'init':
        info = { title: String(m.title || ''), env: m.env, requests: m.requests | 0, skipped: m.skipped | 0 };
        if (m.caps) caps = m.caps;
        render();
        break;
      case 'started':
        running = true; samples = []; report = null; error = ''; durationS = Number(m.duration) || 10;
        origins = Array.isArray(m.origins) ? m.origins.map(String) : [];
        render();
        break;
      case 'sample':
        if (m.sample && typeof m.sample === 'object') { samples.push(m.sample); render(); }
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
