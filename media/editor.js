// Request editor webview. Plain JS, no dependencies, no network access.
// All user data is rendered with textContent / createElement (never innerHTML).
(function () {
  const vscode = acquireVsCodeApi();
  const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
  const SIO_RESERVED = ['connect', 'connect_error', 'disconnect', 'disconnecting', 'newListener', 'removeListener'];
  const BODY_TYPES = [
    ['none', 'None'], ['json', 'JSON'], ['text', 'Text'], ['xml', 'XML'],
    ['form-urlencoded', 'Form'], ['form-data', 'Multipart'], ['graphql', 'GraphQL'], ['binary', 'File'],
  ];
  const AUTH_TYPES = [['none', 'None'], ['inherit', 'Inherit'], ['basic', 'Basic'], ['bearer', 'Bearer'], ['digest', 'Digest'], ['ntlm', 'NTLM'], ['awsv4', 'AWS SigV4'], ['oauth2', 'OAuth2']];
  const CERT_KEYS = ['cert', 'key', 'pfx', 'ca'];
  // Mirrors of src/model/schema.ts (ASSERTION_OPS, JSON_TYPES, PATH_RE); keep in sync.
  const ASSERT_OPS = {
    json: ['equals', 'notEquals', 'contains', 'exists', 'notExists', 'type'],
    header: ['equals', 'contains', 'exists', 'notExists'],
    body: ['contains', 'notContains'],
  };
  const JSON_TYPES = ['string', 'number', 'boolean', 'null', 'object', 'array'];
  const LOOPBACK_RE = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([1-9][0-9]{0,4})(\/[A-Za-z0-9._~/-]*)?$/;
  const PATH_RE = /^\$(?:\.[A-Za-z_$][A-Za-z0-9_$-]*|\[\d+\]|\["(?:[^"\\]|\\.)*"\])*$/;
  // Mirror of src/model/varTokens.ts tokenize(); keep the regex in sync.
  const VAR_RE = /\{\{\s*([A-Za-z0-9_.$-]+)\s*\}\}/g;

  const saved = vscode.getState() || {};
  const ui = {
    split: typeof saved.split === 'number' ? saved.split : 0.5,
    activeTab: saved.activeTab || 'params',
    respTab: saved.respTab || 'body',
    respMode: saved.respMode || 'pretty',
    respWrap: saved.respWrap !== false,
    autoOpen: saved.autoOpen === true,
    // Workspace-relative request file: lets the extension reopen this tab after a window reload.
    file: typeof saved.file === 'string' ? saved.file : undefined,
  };
  function persist() { vscode.setState(ui); }

  let req = null;
  let file = '';
  let envName = null;
  let lastEntry = null;
  let historyItems = [];
  let selectedHist = 0;
  let missingVars = [];
  let sending = false;
  let saveTimer = null;
  let varsTimer = null;
  let lastVarKey = '';
  let varInfo = new Map();
  let varLine = '';
  // WebSocket / SSE (state lives in the extension host; timeline mirrored here, memory only).
  let streamState = 'closed';
  let streamConnecting = false;
  let streamInfo = {};
  let timeline = [];
  const MAX_TL = 2000;
  const tl = { q: '', dir: 'all' };
  const isWs = () => req && req.protocol === 'websocket';
  const isSse = () => req && req.protocol === 'sse';
  const isGrpc = () => req && req.protocol === 'grpc';
  const isSio = () => req && req.protocol === 'socketio';
  /** WebSocket or Socket.IO: two-way message streams with a draft. */
  const isDuplex = () => isWs() || isSio();
  const isStream = () => isWs() || isSse() || isGrpc() || isSio();
  let grpcList = null; // { methods, source, warnings } or { error } from "Load methods"
  let grpcLoading = false;
  let grpcSeq = 0; // id of the latest describe request; older replies are ignored
  let grpcAutoKey = ''; // target the methods were last auto-loaded for
  let grpcAutoTimer = null;
  const GRPC_AUTO_MS = 600;
  function grpcTargetKey() {
    const g = (req && req.grpc) || {};
    return [req.url, (g.protoFiles || []).join(','), (g.importPaths || []).join(','), (req.settings && req.settings.verifySsl) === false].join('|');
  }
  /** Ask the host for the service/method list. Always allowed, in any state (a newer request supersedes an older one). */
  function grpcRefresh(auto) {
    if (!isGrpc()) return;
    grpcAutoKey = grpcTargetKey();
    grpcLoading = true; grpcList = null;
    if (!auto) saveNow();
    vscode.postMessage({ type: 'grpcDescribe', request: req, seq: ++grpcSeq, auto: !!auto });
  }
  /** Repaint gRPC method UI without stealing focus from a field being typed in. */
  function grpcRepaint() {
    const a = document.activeElement;
    const typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || (a.closest && a.closest('.cm-host')));
    if (!typing) { renderRequest(); return; }
    const sel = document.getElementById('grpc-method');
    if (sel) sel.replaceWith(grpcMethodSelect());
  }
  /** Auto-load on open and when the target changes (debounced); never repeats for the same target. */
  function grpcAutoLoad() {
    clearTimeout(grpcAutoTimer);
    if (!isGrpc() || !req.url.trim()) return;
    grpcAutoTimer = setTimeout(() => {
      if (!isGrpc() || !req.url.trim() || grpcTargetKey() === grpcAutoKey) return;
      grpcRefresh(true); grpcRepaint();
    }, GRPC_AUTO_MS);
  }

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k === 'value') el.value = v;
        else if (k === 'checked') el.checked = !!v;
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function tokenize(text) {
    const out = [];
    let last = 0;
    for (const m of String(text).matchAll(VAR_RE)) {
      const i = m.index || 0;
      if (i > last) out.push({ kind: 'text', text: text.slice(last, i) });
      out.push({ kind: 'var', text: m[0], name: m[1] });
      last = i + m[0].length;
    }
    if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
    return out;
  }

  // ---------- save / send ----------
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => vscode.postMessage({ type: 'save', request: req }), 400);
    scheduleVars();
    if (ui.activeTab === 'headers') scheduleAutoHeaders();
  }
  // Headers tab "Auto-generated" rows, computed by the extension (variables, cookie jar; secrets masked).
  let autoRows = null;
  let autoTimer;
  let autoBox = null;
  function scheduleAutoHeaders() {
    if (!req || isGrpc() || isSio()) return;
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => vscode.postMessage({ type: 'autoHeaders', request: req }), 250);
  }
  function saveNow() {
    clearTimeout(saveTimer);
    vscode.postMessage({ type: 'save', request: req });
  }
  function send() {
    clearTimeout(saveTimer);
    clearSendError(); // a retry: a refusal of this attempt shows again
    if (isStream()) {
      if (isDuplex() && streamState === 'open') { sendMessage(); return; }
      if (isGrpc() && streamState === 'open' && streamInfo.clientStreaming) { vscode.postMessage({ type: 'grpcWrite', text: (req.body && req.body.content) || '{}' }); return; }
      if (streamState === 'closed' && !streamConnecting) vscode.postMessage({ type: 'connect', request: req });
      return;
    }
    if (gql.subView) { gql.subView = false; }
    vscode.postMessage({ type: "send", request: req });
  }
  function sendMessage() {
    const b = req.body;
    const text = b.content || '';
    if (b.type === 'json' && CM) {
      const p = problemFor('json', text);
      if (p && text.trim() && !/\{\{/.test(text)) { showError(`Message not sent: invalid JSON at line ${p.line}, column ${p.column}: ${p.message}. Switch to Text to send it as-is.`); return; }
    }
    if (!text && !isSio()) { showError('Message is empty.'); return; }
    showError('');
    if (isSio()) vscode.postMessage({ type: 'sioEmit', event: (req.socketio && req.socketio.event) || 'message', text, json: b.type === 'json' });
    else vscode.postMessage({ type: 'wsSend', text });
  }

  // ---------- variables ----------
  const enabled = (list) => (list || []).filter((kv) => kv.enabled !== false);
  function varTexts() {
    if (!req) return [];
    // A {{name}} covered by a non-empty path param value is resolved by the request itself.
    let url = req.url || '';
    for (const pp of ownPathParams()) url = url.split(new RegExp('\\{\\{\\s*' + pp.name.replace(/[.$]/g, '\\$&') + '\\s*\\}\\}')).join(pp.value);
    const t = [url];
    for (const kv of enabled(req.params).concat(enabled(req.headers))) t.push(kv.name, kv.value);
    const b = req.body;
    if (b.type !== 'none') {
      if (b.content) t.push(b.content);
      if (b.type === 'graphql' && b.variables) t.push(b.variables);
      if (b.type === 'form-urlencoded' || b.type === 'form-data') for (const kv of enabled(b.form)) t.push(kv.name, kv.value);
    }
    const a = req.auth;
    if (a.type === 'basic') t.push(a.username, a.password);
    if (a.type === 'bearer') t.push(a.token, a.prefix || '');
    if (a.type === 'digest') t.push(a.username, a.password);
    if (a.type === 'awsv4') t.push(a.accessKeyId, a.secretAccessKey, a.sessionToken || '', a.region, a.service);
    const cc = req.settings && req.settings.clientCert;
    if (cc) for (const k of CERT_KEYS.concat(['passphrase'])) if (cc[k]) t.push(cc[k]);
    if (a.type === 'oauth2') {
      t.push(a.tokenUrl, a.clientId, a.clientSecret, a.scope || '', a.audience || '', a.authUrl || '');
      for (const kv of enabled(a.extraParams)) t.push(kv.name, kv.value);
    }
    for (const as of (req.expect && req.expect.assertions) || []) if (typeof as.value === 'string') t.push(as.value);
    return t;
  }
  function ownPathParams() { return (req && req.pathParams || []).filter((p) => p.enabled !== false && p.name && p.value !== ''); }
  function varNames() {
    const seen = [];
    for (const t of varTexts()) for (const tok of tokenize(t || '')) if (tok.kind === 'var' && !seen.includes(tok.name)) seen.push(tok.name);
    return seen;
  }
  function scheduleVars(force) {
    clearTimeout(varsTimer);
    varsTimer = setTimeout(() => {
      const names = varNames();
      const key = names.join('\n');
      if (!force && key === lastVarKey) return;
      lastVarKey = key;
      vscode.postMessage({ type: 'vars', names });
    }, force ? 0 : 250);
  }
  function varTitle(name) {
    const v = varInfo.get(name);
    if (!v) return name;
    if (!v.resolved) return `${name}: not defined in ${envName || 'any environment (no active environment)'}. Ctrl+click (Cmd+click) to add it, or use the link under the URL.`;
    if (v.secret) return `${name} = ${v.preview} (secret, masked)`;
    return `${name} = ${v.preview}`;
  }

  function varAtCaret(text, pos) {
    VAR_RE.lastIndex = 0;
    let m;
    while ((m = VAR_RE.exec(text))) if (pos >= m.index && pos <= m.index + m[0].length) return m[1];
    return null;
  }

  // ---------- URL bar with highlight overlay ----------
  let urlInput = null;
  let urlHl = null;
  function paintUrl() {
    if (!urlHl) return;
    const nodes = tokenize(req.url).map((tok) => {
      if (tok.kind === 'text') return document.createTextNode(tok.text);
      const v = varInfo.get(tok.name);
      const own = ownPathParams().some((p) => p.name === tok.name);
      const cls = own ? 'var ok' : !v ? 'var' : v.resolved ? 'var ok' : 'var bad';
      return h('span', { class: cls, 'data-name': tok.name }, tok.text);
    });
    urlHl.replaceChildren(...nodes, document.createTextNode('\u200b'));
    urlHl.scrollLeft = urlInput.scrollLeft;
  }
  function urlHover(e) {
    let title = '';
    for (const s of urlHl.querySelectorAll('span.var')) {
      const r = s.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right) { title = varTitle(s.getAttribute('data-name')); break; }
    }
    if (urlInput.title !== title) urlInput.title = title;
  }

  // Unresolved {{vars}}: the line under the URL names each one as a button that opens the add-variable flow.
  function unresolvedNames() { return [...varInfo.values()].filter((v) => !v.resolved).map((v) => v.name); }
  function addVariable(name) { vscode.postMessage({ type: 'addVariable', name }); }
  function paintMeta() {
    const el = document.getElementById('varline');
    if (!el) return;
    const names = unresolvedNames();
    el.hidden = !varLine;
    if (!varLine) { el.replaceChildren(); return; }
    if (!names.length) { el.textContent = varLine; return; }
    el.replaceChildren(document.createTextNode(`${names.length} unresolved variable${names.length === 1 ? '' : 's'}: `),
      ...names.flatMap((n, i) => [i ? document.createTextNode(' ') : null,
        h('button', { class: 'linkbtn var-add', 'data-name': n, title: `Add {{${n}}} to the active environment or a .env file`, onclick: () => addVariable(n) }, `{{${n}}}`)].filter(Boolean)),
      h('span', { class: 'muted' }, ' (click to add)'));
  }

  // ---------- tabs ----------
  function subtabs(items, current, onPick) {
    return h('div', { class: 'subtabs', role: 'tablist' }, items.map(([id, label, n]) =>
      h('button', { role: 'tab', class: id === current ? 'st on' : 'st', 'data-tab': id, 'aria-selected': id === current ? 'true' : 'false', onclick: () => onPick(id) },
        label, n ? h('span', { class: 'n' }, n) : null)));
  }
  function seg(items, current, onPick, label) {
    return h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label }, items.map(([id, l]) =>
      h('button', { class: id === current ? 'on' : '', role: 'radio', 'aria-checked': id === current ? 'true' : 'false', onclick: () => onPick(id) }, l)));
  }
  const countEnabled = (list) => (list || []).filter((x) => x.enabled !== false && x.name).length;
  function reqTabs() {
    const b = req.body;
    if (isGrpc()) {
      const g = req.grpc || {};
      return [['message', 'Message', 'JSON'], ['grpc', 'gRPC', g.method || ''], ['headers', 'Metadata', countEnabled(req.headers) || ''],
        ['auth', 'Auth', req.auth.type === 'none' ? '' : req.auth.type], ['docs', 'Docs', req.docs ? '\u25cf' : ''], ['settings', 'Settings', '']];
    }
    if (isStream()) {
      const t = [];
      if (isDuplex()) t.push(['message', isSio() ? 'Emit' : 'Message', b.type === 'none' ? '' : b.type === 'json' ? 'JSON' : 'Text']);
      t.push(['params', 'Params', countEnabled(req.params) || ''], ['headers', 'Headers', countEnabled(req.headers) || ''],
        ['auth', 'Auth', req.auth.type === 'none' ? '' : req.auth.type], ['docs', 'Docs', req.docs ? '\u25cf' : ''], ['settings', 'Settings', '']);
      return t;
    }
    const formN = (b.type === 'form-urlencoded' || b.type === 'form-data') ? countEnabled(b.form) : 0;
    return [
      ['params', 'Params', (countEnabled(req.params) + pathVarNames(req.url || '').length) || ''],
      ['headers', 'Headers', countEnabled(req.headers) || ''],
      ['body', 'Body', b.type === 'none' ? '' : formN || (BODY_TYPES.find((x) => x[0] === b.type) || [, ''])[1]],
      ['auth', 'Auth', req.auth.type === 'none' ? '' : req.auth.type],
      ['tests', 'Tests', ((drafts ? drafts.length : ((req.expect && req.expect.assertions) || []).length) + (capDrafts ? capDrafts.length : (req.capture || []).length)) || ''],
      ['scripts', 'Scripts', ((req.scripts && req.scripts.pre ? 1 : 0) + (req.scripts && req.scripts.post ? 1 : 0)) || ''],
      ['prerun', 'Pre-run', ((req.preRun && req.preRun.steps ? req.preRun.steps.length : 0) + (req.preRun && req.preRun.clearCookies ? 1 : 0)) || ''],
      ['docs', 'Docs', req.docs ? '\u25cf' : ''],
      ['settings', 'Settings', ''],
    ];
  }
  // Pre/post-request JavaScript (docs/SCRIPTING.md). Full-width code editors (Monaco, JavaScript colouring,
  // VS Code theme); plain textareas when the editor bundle is not available. Empty removes the script.
  function scriptsEditor() {
    const setScript = (key, v) => {
      const sc = Object.assign({}, req.scripts || {});
      if (v) sc[key] = v; else delete sc[key];
      if (sc.pre || sc.post) req.scripts = sc; else delete req.scripts;
      refreshCounts();
    };
    const area = (key, label, ph) => {
      const value = (req.scripts && req.scripts[key]) || '';
      if (CM) {
        const host = codeEditor(value, 'javascript', label, (v) => setScript(key, v));
        host.classList.add('script-host');
        host.setAttribute('data-script', key);
        return h('div', { class: 'script-block' }, h('div', { class: 'label' }, label), host, value ? null : h('div', { class: 'muted small mono' }, 'Example: ' + ph));
      }
      const ta = h('textarea', { class: 'script-area', 'data-script': key, rows: '10', spellcheck: 'false', placeholder: ph, 'aria-label': label });
      ta.value = value;
      ta.addEventListener('input', () => { setScript(key, ta.value); scheduleSave(); });
      return h('div', { class: 'script-block' }, h('div', { class: 'label' }, label), ta);
    };
    return h('div', { class: 'scripts' },
      h('div', { class: 'hint' }, 'JavaScript with pw.variables, pw.request, pw.response, pw.test and pw.expect. Runs in a sandbox with no file, network or process access, 1 s limit. A pre-request error stops the send. Results show in the response panel: pw.test results under Tests, console.log output under Logs. Not run by the CLI.'),
      area('pre', 'Pre-request script', "pw.variables.set('ts', String(Date.now()));"),
      area('post', 'Post-request script', "pw.test('ok', () => pw.response.to.have.status(200));"));
  }
  // Pre-run requests (src/prerun/prerun.ts): other saved requests run before this one, under a condition.
  const PRE_RUN_CONDS = [['always', 'Run always'], ['once', 'Run only once'], ['everyMins', 'Run every X minutes'], ['varEquals', 'When variable is value'], ['varEmpty', 'When variable is empty']];
  // Rows being edited (incomplete ones included); only valid rows are written to req.preRun.steps.
  let prDrafts = null;
  function preRunValid(st) {
    const p = (st.request || '').trim();
    if (!p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split(/[\\/]/).includes('..')) return false;
    if (st.condition === 'everyMins' && !(st.minutes > 0 && st.minutes <= 10080)) return false;
    if ((st.condition === 'varEquals' || st.condition === 'varEmpty') && !/^[A-Za-z_$][A-Za-z0-9_.$-]{0,99}$/.test((st.variable || '').trim())) return false;
    return true;
  }
  function preRunEditor() {
    if (!prDrafts) prDrafts = ((req.preRun && req.preRun.steps) || []).map((s) => Object.assign({}, s));
    const sync = () => {
      const steps = prDrafts.filter(preRunValid).map((s) => {
        const o = { request: s.request.trim(), condition: s.condition };
        if (s.condition === 'everyMins') o.minutes = s.minutes;
        if (s.condition === 'varEquals' || s.condition === 'varEmpty') o.variable = s.variable.trim();
        if (s.condition === 'varEquals') o.value = s.value || '';
        return o;
      });
      const clear = !!(req.preRun && req.preRun.clearCookies);
      if (steps.length || clear) req.preRun = Object.assign({ steps }, clear ? { clearCookies: true } : {});
      else delete req.preRun;
      changed(); refreshCounts();
    };
    const box = h('div', { class: 'prerun' });
    const paint = () => {
      const clear = h('input', { type: 'checkbox', 'data-prerun': 'clearCookies', checked: !!(req.preRun && req.preRun.clearCookies) });
      clear.addEventListener('change', () => {
        req.preRun = Object.assign({ steps: (req.preRun && req.preRun.steps) || [] }, clear.checked ? { clearCookies: true } : {});
        sync();
      });
      const list = h('datalist', { id: 'prerun-targets' }, preRunTargets.map((t) => h('option', { value: t })));
      const rows = prDrafts.map((st, i) => {
        const path = h('input', { class: 'mono', 'data-prerun': 'request', list: 'prerun-targets', placeholder: 'auth/login.json', value: st.request || '', 'aria-label': 'Pre-run request path' });
        path.addEventListener('input', () => { st.request = path.value; sync(); });
        const cond = h('select', { 'data-prerun': 'condition', 'aria-label': 'Condition' }, PRE_RUN_CONDS.map(([v, l]) => h('option', { value: v }, l)));
        cond.value = st.condition || 'always';
        cond.addEventListener('change', () => {
          st.condition = cond.value;
          if (st.condition === 'everyMins' && !st.minutes) st.minutes = 10;
          sync(); paint();
        });
        const extra = [];
        if (st.condition === 'everyMins') {
          const n = h('input', { type: 'number', min: '1', step: '1', 'data-prerun': 'minutes', value: String(st.minutes || ''), 'aria-label': 'Minutes', class: 'num' });
          n.addEventListener('input', () => { st.minutes = Number(n.value); sync(); });
          extra.push(n, h('span', { class: 'muted' }, 'min'));
        }
        if (st.condition === 'varEquals' || st.condition === 'varEmpty') {
          const v = h('input', { class: 'mono', 'data-prerun': 'variable', placeholder: 'token', value: st.variable || '', 'aria-label': 'Variable name' });
          v.addEventListener('input', () => { st.variable = v.value; sync(); });
          extra.push(h('span', { class: 'muted' }, '{{'), v, h('span', { class: 'muted' }, '}}'));
        }
        if (st.condition === 'varEquals') {
          const v = h('input', { class: 'mono', 'data-prerun': 'value', placeholder: 'value', value: st.value || '', 'aria-label': 'Value' });
          v.addEventListener('input', () => { st.value = v.value; sync(); });
          extra.push(h('span', { class: 'muted' }, 'is'), v);
        }
        if (st.condition === 'varEmpty') extra.push(h('span', { class: 'muted' }, 'is empty'));
        const bad = preRunValid(st) ? null : h('span', { class: 'warn', 'data-prerun': 'incomplete' }, 'incomplete, not saved');
        const del = h('button', { class: 'ib', title: 'Remove', 'data-prerun': 'remove', onclick: () => { prDrafts.splice(i, 1); sync(); paint(); } }, '\u2715');
        return h('div', { class: 'prerun-row' }, path, cond, ...extra, bad, del);
      });
      const add = h('button', { class: 'ib', 'data-prerun': 'add', onclick: () => { prDrafts.push({ request: preRunTargets[0] || '', condition: 'always' }); sync(); paint(); } }, '+ Add pre-run request');
      box.replaceChildren(
        h('div', { class: 'hint' }, 'Requests to run before this one, in order, under a condition. Their captures feed this request. If one cannot be sent, this request is not sent. "Only once" and "every X minutes" are remembered for this VS Code session (per run in the runner). The CLI does not run pre-run requests.'),
        h('label', { class: 'check' }, clear, ' Clear cookies (active environment) before running'),
        list, ...rows, add);
    };
    paint();
    return box;
  }
  function refreshCounts() {
    for (const [id, , n] of reqTabs()) {
      const btn = document.querySelector(`.req .subtabs .st[data-tab="${id}"]`);
      if (!btn) continue;
      let span = btn.querySelector('.n');
      if (!n) { if (span) span.remove(); continue; }
      if (!span) { span = h('span', { class: 'n' }); btn.append(span); }
      span.textContent = String(n);
    }
  }
  function changed() { refreshCounts(); scheduleSave(); }

  // ---------- KV table ----------
  function kvTable(list, placeholder) {
    const table = h('table', { class: 'kv' });
    const rebuild = (focus) => {
      const fresh = kvTable(list, placeholder);
      table.replaceWith(fresh);
      if (focus) {
        const inp = fresh.querySelectorAll('tbody tr')[focus.row]?.querySelectorAll('input.cell')[focus.col];
        if (inp) { inp.focus(); const n = inp.value.length; inp.setSelectionRange(n, n); }
      }
    };
    const body = h('tbody');
    list.forEach((kv, i) => {
      const tr = h('tr', { class: kv.enabled === false ? 'off' : '' });
      tr.append(
        h('td', { class: 'cb' }, h('input', { type: 'checkbox', title: 'Enabled', 'aria-label': 'Enabled', checked: kv.enabled !== false, onchange: (e) => {
          if (e.target.checked) delete kv.enabled; else kv.enabled = false;
          tr.classList.toggle('off', kv.enabled === false); changed();
        } })),
        h('td', null, h('input', { class: 'cell', placeholder: placeholder[0], 'aria-label': placeholder[0], spellcheck: 'false', value: kv.name, oninput: (e) => { kv.name = e.target.value; changed(); } })),
        h('td', null, h('input', { class: 'cell', placeholder: placeholder[1], 'aria-label': placeholder[1], spellcheck: 'false', value: kv.value, oninput: (e) => { kv.value = e.target.value; changed(); } })),
        h('td', { class: 'del' }, h('button', { class: 'ib', title: 'Remove row', 'aria-label': 'Remove row', onclick: () => { list.splice(i, 1); changed(); rebuild(); } }, '\u00d7')));
      body.append(tr);
    });
    const ghostInput = (col) => h('input', { class: 'cell', placeholder: col === 0 ? 'Add ' + placeholder[0] : placeholder[1], 'aria-label': 'New ' + placeholder[col], spellcheck: 'false', oninput: (e) => {
      const kv = { name: '', value: '' };
      kv[col === 0 ? 'name' : 'value'] = e.target.value;
      list.push(kv); changed(); rebuild({ row: list.length - 1, col });
    } });
    body.append(h('tr', { class: 'ghost' }, h('td', { class: 'cb' }), h('td', null, ghostInput(0)), h('td', null, ghostInput(1)), h('td', { class: 'del' })));
    table.append(h('thead', null, h('tr', null, h('th', { class: 'cb' }), h('th', null, placeholder[0]), h('th', null, placeholder[1]), h('th', { class: 'del' }))), body);
    return table;
  }

  // ---------- Params tab: path params + query params ----------
  // Mirror of src/model/variables.ts pathVariables(); keep in sync.
  function pathVarNames(url) {
    const end = url.search(/[?#]/);
    let p = (end >= 0 ? url.slice(0, end) : url).trim();
    const host = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(p);
    if (host) p = p.slice(host[0].length); else p = p.replace(/^\{\{\s*[A-Za-z0-9_.$-]+\s*\}\}/, '');
    const seen = [];
    for (const tok of tokenize(p)) if (tok.kind === 'var' && tok.name[0] !== '$' && !seen.includes(tok.name)) seen.push(tok.name);
    return seen;
  }
  let pathBox = null;
  function paintPathParams() {
    if (!pathBox || !req) return;
    const names = pathVarNames(req.url || '');
    if (!names.length) { pathBox.replaceChildren(); pathBox.hidden = true; return; }
    pathBox.hidden = false;
    const list = req.pathParams || [];
    const rows = names.map((n) => {
      const own = list.find((p) => p.name === n);
      const v = varInfo.get(n);
      const envDesc = !v ? '' : v.resolved ? (v.secret ? 'environment: (secret)' : 'environment: ' + v.preview) : 'not set in ' + (envName || 'any environment');
      const input = h('input', { class: 'cell', 'aria-label': `Value for path param ${n}`, spellcheck: 'false', value: own ? own.value : '',
        placeholder: v && v.resolved ? (v.secret ? 'from environment (secret)' : 'from environment: ' + v.preview) : 'value for this request',
        oninput: (e) => {
          const val = e.target.value;
          let arr = (req.pathParams || []).filter((p) => p.name !== n);
          if (val !== '') arr = arr.concat([{ name: n, value: val }]);
          if (arr.length) req.pathParams = arr; else delete req.pathParams;
          changed(); paintUrl();
        } });
      return h('tr', null, h('td', { class: 'cb' }), h('td', { class: 'mono' }, n), h('td', null, input),
        h('td', { class: 'muted small' }, envDesc, !v || v.resolved ? null : h('button', { class: 'linkbtn', title: `Add {{${n}}} to the environment instead`, onclick: () => addVariable(n) }, ' add to environment')));
    });
    pathBox.replaceChildren(
      h('div', { class: 'label' }, 'Path params'),
      h('table', { class: 'kv path-params' },
        h('thead', null, h('tr', null, h('th', { class: 'cb' }), h('th', null, 'name'), h('th', null, 'value (this request)'), h('th', null, 'fallback'))),
        h('tbody', null, rows)),
      h('p', { class: 'muted' }, 'Path params are the {{names}} in the URL path. A value here is saved in this request file and used only in its URL. Leave it empty to use the active environment or .env (use that for secrets).'));
  }
  function paramsPane() {
    pathBox = h('div', { class: 'path-box' });
    paintPathParams();
    const query = h('div', null, h('div', { class: 'label' }, 'Query params'), kvTable(req.params, ['name', 'value']));
    return h('div', { class: 'pane-body' }, pathBox, query);
  }

  // ---------- multipart table (text and file fields) ----------
  function pickFile(target) { vscode.postMessage({ type: 'pickFile', target }); }
  // Postman-style form-data table: key | type | value | Content-Type | description.
  function formDataTable(list) {
    const table = h('table', { class: 'kv form-data' });
    const rebuild = () => table.replaceWith(formDataTable(list));
    const body = h('tbody');
    list.forEach((f, i) => {
      const isFile = f.type === 'file';
      const tr = h('tr', { class: f.enabled === false ? 'off' : '' });
      const typeSel = h('select', { class: 'cell', 'aria-label': 'Field type', title: 'Text value or file upload', onchange: (e) => {
        if (e.target.value === 'file') f.type = 'file'; else { delete f.type; delete f.contentType; delete f.fileName; }
        f.value = ''; changed(); rebuild();
      } }, h('option', { value: 'text', selected: !isFile }, 'Text'), h('option', { value: 'file', selected: isFile }, 'File'));
      const pathInput = h('input', { class: 'cell mono', placeholder: 'Choose a file or type a path', 'aria-label': 'File path', spellcheck: 'false', value: f.value, title: f.value || 'Path relative to the workspace folder',
        oninput: (e) => { f.value = e.target.value; e.target.title = f.value || 'Path relative to the workspace folder'; changed(); } });
      const valueCell = isFile
        ? h('div', { class: 'file-cell' }, pathInput,
          h('button', { class: 'btn2 small', title: 'Choose file', 'aria-label': 'Choose file', onclick: () => pickFile(i) }, 'Choose...'))
        : h('input', { class: 'cell', placeholder: 'value', 'aria-label': 'value', spellcheck: 'false', value: f.value, oninput: (e) => { f.value = e.target.value; changed(); } });
      const ctCell = isFile
        ? h('input', { class: 'cell mono', placeholder: 'auto', 'aria-label': 'Part Content-Type', title: 'Content-Type of this part. Empty = auto: detected from the file extension (for example .png -> image/png, unknown -> application/octet-stream).', spellcheck: 'false', value: f.contentType || '',
          oninput: (e) => { if (e.target.value) f.contentType = e.target.value; else delete f.contentType; changed(); } })
        : h('span', { class: 'muted small', title: 'Text parts are sent without a Content-Type header; servers read them as text/plain.' }, 'text (none sent)');
      tr.append(
        h('td', { class: 'cb' }, h('input', { type: 'checkbox', title: 'Enabled', 'aria-label': 'Enabled', checked: f.enabled !== false, onchange: (e) => {
          if (e.target.checked) delete f.enabled; else f.enabled = false;
          tr.classList.toggle('off', f.enabled === false); changed();
        } })),
        h('td', null, h('input', { class: 'cell', placeholder: 'key', 'aria-label': 'Key', spellcheck: 'false', value: f.name, oninput: (e) => { f.name = e.target.value; changed(); } })),
        h('td', { class: 'ftype' }, typeSel),
        h('td', { class: 'fval' }, valueCell),
        h('td', { class: 'fct' }, ctCell),
        h('td', { class: 'fdesc' }, h('input', { class: 'cell', placeholder: 'description', 'aria-label': 'Description (not sent)', title: 'Your note; never sent', spellcheck: 'false', value: f.description || '',
          oninput: (e) => { if (e.target.value) f.description = e.target.value; else delete f.description; scheduleSave(); } })),
        h('td', { class: 'del' }, h('button', { class: 'ib', title: 'Remove row', 'aria-label': 'Remove row', onclick: () => { list.splice(i, 1); changed(); rebuild(); } }, '\u00d7')));
      body.append(tr);
    });
    body.append(h('tr', { class: 'ghost' }, h('td', { class: 'cb' }), h('td', { colspan: '6' },
      h('button', { class: 'btn2', onclick: () => { list.push({ name: '', value: '' }); changed(); rebuild(); } }, '+ Text field'), ' ',
      h('button', { class: 'btn2', onclick: () => { list.push({ name: 'file', value: '', type: 'file' }); changed(); rebuild(); pickFile(list.length - 1); } }, '+ File'))));
    table.append(
      h('colgroup', null, h('col', { class: 'c-cb' }), h('col', { class: 'c-key' }), h('col', { class: 'c-type' }), h('col', { class: 'c-val' }), h('col', { class: 'c-ct' }), h('col', { class: 'c-desc' }), h('col', { class: 'c-del' })),
      h('thead', null, h('tr', null, h('th', { class: 'cb' }), h('th', null, 'Key'), h('th', null, 'Type'), h('th', null, 'Value'),
        h('th', { title: 'Per-part Content-Type for file fields. Empty = auto (from the file extension).' }, 'Content-Type'), h('th', null, 'Description'), h('th', { class: 'del' }))), body);
    return table;
  }

  // ---------- panes ----------
  function codeArea(value, onInput, cls) {
    return h('textarea', { class: 't code ' + (cls || ''), spellcheck: 'false', value: value || '', oninput: (e) => { onInput(e.target.value); scheduleSave(); } });
  }

  // Body editors: Monaco from dist/bodyEditor.js (bundled, offline).
  // Falls back to a plain textarea if the bundle failed to load.
  const CM = window.PlainwireBodyEditor;
  let liveViews = [];
  // Clipboard for every Monaco instance goes through the extension host
  // (vscode.env.clipboard): the webview iframe cannot read the OS clipboard.
  const clipWaits = new Map();
  let clipSeq = 0;
  if (CM && CM.setClipboardBridge) {
    CM.setClipboardBridge({
      read: () => new Promise((resolve, reject) => {
        const id = ++clipSeq;
        const t = setTimeout(() => { clipWaits.delete(id); reject(new Error('clipboard timeout')); }, 3000);
        clipWaits.set(id, (text) => { clearTimeout(t); resolve(text); });
        vscode.postMessage({ type: 'clipboardRead', id });
      }),
      write: (text) => { vscode.postMessage({ type: 'copy', text: String(text) }); },
    });
  }
  function destroyViews() { for (const v of liveViews) v.destroy(); liveViews = []; }
  function codeEditor(value, mode, label, onText, schema) {
    if (!CM) return codeArea(value, onText);
    const host = h('div', { class: 'cm-host' });
    liveViews.push(CM.create(host, { doc: value || '', mode, label, schema: schema || undefined, onChange: (v) => { onText(v); scheduleSave(); }, onSubmit: () => send() }));
    return host;
  }

  // ---------- GraphQL schema (introspection) ----------
  // Schema text is untrusted: rendered with text nodes only (h()).
  const gql = { asked: false, schema: null, status: '', state: 'none', open: true, autoUrl: '', nav: null, search: '', view: null, explorer: null, mode: 'builder', expanded: new Set(), builderErr: '', syncTimer: null, subView: false };
  const gqlSubLive = () => streamState === 'open' || streamState === 'connecting' || streamConnecting;
  const gqlHasSub = (q) => /(^|[\s}])subscription\b/.test(String(q || '').replace(/#[^\n]*/g, ''));
  function gqlSetSchema(data, meta) {
    try {
      gql.schema = CM.gqlSchema.loadSchema(data);
      const n = CM.gqlSchema.schemaStats(gql.schema);
      gql.state = 'ok';
      gql.status = `Schema: ${n.types} types, ${n.queries} queries, ${n.mutations} mutations${n.subscriptions ? `, ${n.subscriptions} subscriptions` : ''}${meta && meta.fetchedAt ? ` (${/^from /.test(meta.fetchedAt) ? '' : 'fetched '}${meta.fetchedAt})` : ''}. Ctrl+Space for suggestions.`;
    } catch (e) {
      gql.schema = null; gql.state = 'error'; gql.status = 'Schema could not be used: ' + (e && e.message ? e.message : String(e));
    }
    if (gql.view) CM.setSchema(gql.view, gql.schema || undefined);
  }
  function graphqlToolbar() {
    if (!CM) return null;
    return h('div', { class: 'gql-bar row' },
      h('button', { class: 'btn2', disabled: gql.state === 'loading', title: 'Send an introspection query to this URL (same headers, auth and host confirmation as Send)', onclick: () => {
        gql.state = 'loading'; gql.status = 'Fetching schema...'; renderRequestKeepFocus();
        vscode.postMessage({ type: 'graphqlSchema', request: req });
      } }, gql.schema ? 'Refresh schema' : 'Fetch schema'),
      gqlSubLive() ? h('button', { class: 'btn2', title: 'Unsubscribe (complete) and close the WebSocket', onclick: () => vscode.postMessage({ type: 'disconnect' }) }, 'Stop subscription')
        : gqlHasSub(req.body.content) ? h('button', { class: 'btn2', title: 'Run the subscription over WebSocket (graphql-transport-ws), same URL with ws(s)://', onclick: () => {
          gql.subView = true; renderResponse();
          vscode.postMessage({ type: 'gqlSubscribe', request: req });
        } }, 'Subscribe') : null,
      h('button', { class: 'btn2', disabled: gql.state === 'loading', title: 'Load the schema from a local SDL (.graphql) or introspection JSON file instead of the endpoint', onclick: () => {
        vscode.postMessage({ type: 'graphqlSchemaFile', request: req });
      } }, 'Schema file...'),
      gql.schema ? h('button', { class: 'btn2', 'aria-pressed': gql.open ? 'true' : 'false', onclick: () => { gql.open = !gql.open; renderRequestKeepFocus(); } }, gql.open ? 'Hide explorer' : 'Explorer') : null,
      h('span', { class: 'gql-status ' + (gql.state === 'error' ? 'note err' : 'muted'), role: 'status' }, gql.status || 'No schema yet: Fetch schema enables autocomplete, validation and the explorer.'));
  }
  /** URL pasted or left in GraphQL mode: ask the host to fetch the schema (it only does so for trusted hosts, no prompt). */
  function gqlAutoFetch() {
    if (!req || !req.body || req.body.type !== 'graphql' || isStream() || !CM) return;
    const url = String(req.url || '').trim();
    if (!url || url === gql.autoUrl || gql.state === 'loading') return;
    gql.autoUrl = url;
    gql.state = 'loading'; gql.status = 'Fetching schema...';
    renderRequestKeepFocus();
    vscode.postMessage({ type: 'graphqlSchemaAuto', request: req });
  }
  function gqlExplorerHost() {
    const box = h('div', { class: 'gql-explorer', role: 'region', 'aria-label': 'GraphQL schema explorer' });
    gql.explorer = box;
    renderGqlExplorer();
    return box;
  }
  function gqlInsert(kind, name) {
    if (!gql.view || !gql.schema) return;
    const empty = !CM.getText(gql.view).trim();
    CM.insertAtCursor(gql.view, CM.gqlSchema.fieldSnippet(gql.schema, kind, name, empty));
  }
  function typeLink(label, typeName) {
    return h('button', { class: 'linkish mono', title: 'Show type ' + typeName, onclick: () => { gql.nav = typeName; renderGqlExplorer(); } }, label);
  }
  function fieldRow(f, kind) {
    const args = f.args.length ? h('span', { class: 'muted mono' }, '(' + f.args.map((a) => a.name + ': ' + a.type).join(', ') + ')') : null;
    return h('li', { class: 'gql-field' + (f.deprecated ? ' deprecated' : '') },
      kind ? h('button', { class: 'linkish mono strong', title: 'Insert into the query', onclick: () => gqlInsert(kind, f.name) }, f.name) : h('span', { class: 'mono strong' }, f.name),
      args, h('span', { class: 'muted' }, ': '), typeLink(f.type, f.typeName),
      f.deprecated ? h('span', { class: 'note err' }, ' deprecated: ' + f.deprecated) : null,
      f.description ? h('div', { class: 'muted desc' }, f.description) : null);
  }
  function renderGqlExplorer() {
    const box = gql.explorer;
    if (!box || !gql.schema) return;
    box.replaceChildren();
    const S = CM.gqlSchema;
    box.append(h('div', { class: 'row' }, seg([['builder', 'Builder'], ['browse', 'Browse']], gql.mode, (v) => { gql.mode = v; renderGqlExplorer(); }, 'Explorer mode')));
    if (gql.mode === 'builder') { renderGqlBuilder(box); return; }
    const search = h('input', { class: 't grow', type: 'search', placeholder: 'Search fields and types', 'aria-label': 'Search schema', value: gql.search, oninput: (e) => {
      gql.search = e.target.value; renderGqlExplorer();
      const again = gql.explorer && gql.explorer.querySelector('input[type=search]');
      if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
    } });
    box.append(h('div', { class: 'row' }, search));
    if (gql.search.trim()) {
      const hits = S.searchSchema(gql.schema, gql.search);
      box.append(hits.length ? h('ul', { class: 'gql-list' }, hits.map((x) => h('li', null,
        x.kind === 'field' ? h('button', { class: 'linkish mono strong', onclick: () => gqlInsert(x.root, x.label) }, x.label) : typeLink(x.label, x.typeName),
        h('span', { class: 'muted' }, x.kind === 'field' ? ` ${x.root} field` : ' type')))) : h('p', { class: 'muted' }, 'No matches.'));
      return;
    }
    if (gql.nav) {
      const t = S.typeInfo(gql.schema, gql.nav);
      box.append(h('div', { class: 'row' }, h('button', { class: 'btn2', onclick: () => { gql.nav = null; renderGqlExplorer(); } }, '\u2190 Root types'),
        h('span', { class: 'mono strong' }, gql.nav), t ? h('span', { class: 'muted' }, ' ' + t.kind) : null));
      if (!t) { box.append(h('p', { class: 'muted' }, 'Unknown type.')); return; }
      if (t.description) box.append(h('p', { class: 'muted desc' }, t.description));
      if (t.interfaces && t.interfaces.length) box.append(h('p', null, 'Implements ', t.interfaces.map((i) => typeLink(i, i))));
      if (t.fields) box.append(h('ul', { class: 'gql-list' }, t.fields.map((f) => fieldRow(f))));
      if (t.inputFields) box.append(h('ul', { class: 'gql-list' }, t.inputFields.map((a) => h('li', null, h('span', { class: 'mono strong' }, a.name), h('span', { class: 'muted' }, ': '), typeLink(a.type, a.type.replace(/[[\]!]/g, '')), a.defaultValue ? h('span', { class: 'muted' }, ' = ' + a.defaultValue) : null, a.description ? h('div', { class: 'muted desc' }, a.description) : null))));
      if (t.enumValues) box.append(h('ul', { class: 'gql-list' }, t.enumValues.map((v) => h('li', null, h('span', { class: 'mono strong' }, v.name), v.deprecated ? h('span', { class: 'note err' }, ' deprecated') : null, v.description ? h('div', { class: 'muted desc' }, v.description) : null))));
      if (t.possibleTypes) box.append(h('p', null, 'Possible types: ', t.possibleTypes.map((p) => typeLink(p, p))));
      return;
    }
    for (const r of S.rootFields(gql.schema)) {
      box.append(h('div', { class: 'label' }, `${r.kind[0].toUpperCase()}${r.kind.slice(1)} (${r.typeName}, ${r.fields.length})`),
        h('ul', { class: 'gql-list' }, r.fields.map((f) => fieldRow(f, r.kind))));
    }
    box.append(h('p', { class: 'muted' }, 'Click a field to insert it at the cursor (a whole operation when the query is empty). Click a type to see its fields.'));
  }
  // Visual builder: checkboxes and inline arguments, synced both ways with the query text.
  function gqlApply(r) {
    if (!r.ok) { gql.builderErr = r.error; renderGqlExplorer(); return; }
    gql.builderErr = '';
    CM.setText(gql.view, r.text);
    if (r.declared) gqlAddVariableKey(r.declared);
    renderGqlExplorer();
  }
  // A variable the builder just declared gets a key in Variables (JSON), value null, when that JSON is an object.
  function gqlAddVariableKey(name) {
    const b = req.body;
    let obj;
    try { obj = b.variables && b.variables.trim() ? JSON.parse(b.variables) : {}; } catch (e) { obj = undefined; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { gql.builderErr = `Declared $${name}; add "${name}" to Variables (JSON) yourself (it is not a JSON object right now).`; return; }
    if (Object.prototype.hasOwnProperty.call(obj, name)) return;
    obj[name] = null;
    b.variables = JSON.stringify(obj, null, 2);
    if (gql.varsView) CM.setText(gql.varsView, b.variables);
    scheduleSave();
  }
  function scheduleGqlSync() {
    if (!gql.open || gql.mode !== 'builder') return;
    clearTimeout(gql.syncTimer);
    gql.syncTimer = setTimeout(renderGqlExplorer, 250);
  }
  function renderGqlBuilder(box) {
    const B = CM.gqlBuilder;
    const text = gql.view ? CM.getText(gql.view) : (req.body.content || '');
    const sel = B.selection(text);
    if (!sel.ok) box.append(h('p', { class: 'note err', role: 'status' }, 'The query does not parse; fix it to use the builder. ' + sel.error));
    else if (gql.builderErr) box.append(h('p', { class: 'note err', role: 'status' }, gql.builderErr));
    const node = (kind, path, f, depth) => {
      const k = kind + ':' + path.join('.');
      const checked = sel.checked.has(k);
      const via = sel.via ? sel.via.get(k) : undefined;
      const aliases = sel.aliases ? sel.aliases.get(k) : undefined;
      const kids = B.hasChildren(gql.schema, f.typeName);
      const open = gql.expanded.has(k);
      const li = h('li', { class: 'gql-bnode' },
        kids ? h('button', { class: 'linkish', 'aria-expanded': open ? 'true' : 'false', 'aria-label': (open ? 'Collapse ' : 'Expand ') + f.name, onclick: () => { if (open) gql.expanded.delete(k); else gql.expanded.add(k); renderGqlExplorer(); } }, open ? '\u25BE' : '\u25B8') : h('span', { class: 'gql-bpad' }, ' '),
        h('label', { title: via ? `Selected through fragment ${via}; edit the fragment in the query` : null }, h('input', { type: 'checkbox', checked: checked ? true : null, disabled: sel.ok && !via ? null : true, 'aria-label': 'Select ' + path.join('.'), onchange: (e) => {
          if (e.target.checked && kids) gql.expanded.add(k);
          gqlApply(B.toggleField(CM.getText(gql.view), kind, path, e.target.checked));
        } }), h('span', { class: 'mono strong' }, ' ' + f.name)),
        h('span', { class: 'muted mono' }, ': ' + f.type),
        aliases ? h('span', { class: 'muted gql-alias' }, ' as ' + aliases.join(', ')) : null,
        via ? h('span', { class: 'muted gql-via' }, ' via ' + via) : null);
      if (checked && !via && f.args.length) {
        const cur = sel.args.get(k) || {};
        li.append(h('div', { class: 'gql-args' }, f.args.map((a) => h('label', { class: 'row' }, h('span', { class: 'mono' }, a.name + ': '),
          h('input', { class: 't mono', placeholder: a.type, 'aria-label': `Argument ${a.name} of ${path.join('.')}`, value: cur[a.name] || '', onchange: (e) => gqlApply(B.setArg(CM.getText(gql.view), kind, path, a.name, e.target.value, a.type)) })))));
      }
      if (kids && open && depth < 12) li.append(h('ul', { class: 'gql-list' }, B.childFields(gql.schema, f.typeName).map((c) => node(kind, [...path, c.name], c, depth + 1))));
      return li;
    };
    for (const r of CM.gqlSchema.rootFields(gql.schema)) {
      box.append(h('div', { class: 'label' }, `${r.kind[0].toUpperCase()}${r.kind.slice(1)} (${r.typeName})`),
        h('ul', { class: 'gql-list gql-tree' }, r.fields.map((f) => node(r.kind, [f.name], f, 0))));
    }
    box.append(h('p', { class: 'muted' }, 'Tick fields to build the query; edits in the query update the ticks. Argument values are GraphQL literals ("text", 1, $var); a $var is declared on the operation with the argument type and added to Variables. Your comments and formatting are kept. Fields selected through a fragment are ticked but read-only (edit the fragment in the query); aliases are shown after the field name.'));
  }
  function explicitContentType() {
    const hdr = enabled(req.headers).find((kv) => (kv.name || '').trim().toLowerCase() === 'content-type');
    return hdr ? hdr.value : undefined;
  }
  function problemFor(mode, text) {
    if (!CM) return undefined;
    if (mode === 'json') return CM.validateJson(text || '');
    if (mode === 'xml') return CM.validateXml(text || '');
    return undefined;
  }
  function statusLine(mode, getText) {
    const el = h('div', { class: 'body-status', role: 'status' });
    const paint = () => {
      // Never claim "Valid" without a parse: if the editor bundle failed to load there is no validator.
      if (!CM && (mode === 'json' || mode === 'xml') && (getText() || '').trim()) { el.className = 'body-status bad'; el.textContent = `${mode.toUpperCase()} not checked: the body editor did not load (reload the editor tab).`; return; }
      const p = problemFor(mode, getText());
      if (p) { el.className = 'body-status bad'; el.textContent = `Invalid ${mode.toUpperCase()} at line ${p.line}, column ${p.column}: ${p.message}`; }
      else if ((mode === 'json' || mode === 'xml') && (getText() || '').trim()) { el.className = 'body-status ok'; el.textContent = `Valid ${mode.toUpperCase()}` + (mode === 'json' && /\{\{/.test(getText()) ? ' ({{variables}} are substituted before sending)' : ''); }
      else { el.className = 'body-status'; el.textContent = ''; }
    };
    paint();
    return { el, paint };
  }
  function contentTypeLine(mode) {
    const own = explicitContentType();
    const auto = CM ? CM.contentTypeFor(mode) : undefined;
    if (mode === 'none') return null;
    return h('div', { class: 'muted ctype' }, 'Content-Type sent: ',
      h('code', null, own !== undefined ? own : (auto || '(none)')),
      own !== undefined ? ' (from your Headers tab, overrides the body type)' : ' (from body type; add a Content-Type header to override)');
  }

  // A send that was refused before anything went out (e.g. "File upload: no file chosen") is about the
  // body as it was; once the body type changes it would describe fields that are no longer shown.
  function clearStalePreSendError() {
    if (lastEntry && lastEntry.response && lastEntry.response.status === 0 && /Nothing was sent\.?$/.test(lastEntry.response.error || '')) { lastEntry = null; renderResponse(); }
    showError('');
  }
  function bodyEditor() {
    const b = req.body;
    // GraphQL mode has one body type: the other types only appear with the HTTP protocol.
    const out = h('div', { class: 'pane-body' }, b.type === 'graphql'
      ? h('p', { class: 'muted small' }, 'GraphQL query and variables. For JSON, form or file bodies, switch the protocol to HTTP.')
      : seg(BODY_TYPES.filter((x) => x[0] !== 'graphql'), b.type, (t) => {
        if (t !== b.type) clearStalePreSendError();
        b.type = t;
        if ((t === 'form-urlencoded' || t === 'form-data') && !b.form) b.form = [];
        scheduleSave(); renderRequest();
      }, 'Body type'));
    const ct = contentTypeLine(b.type);
    if (ct) out.append(ct);
    if (b.type === 'json' || b.type === 'text' || b.type === 'xml') {
      const st = statusLine(b.type, () => b.content);
      out.append(codeEditor(b.content, b.type, `${b.type.toUpperCase()} body`, (v) => { b.content = v; st.paint(); clearSendErrorIfValid(b.type, v); }), st.el);
      const bodyView = CM ? liveViews[liveViews.length - 1] : null;
      if (CM && (b.type === 'json' || b.type === 'xml')) {
        out.append(h('div', { class: 'row' }, h('button', { class: 'btn2', onclick: () => {
          // Formats inside the editor (one undo step); onChange saves.
          try { if (bodyView) CM.format(bodyView); } catch (err) {
            showError(b.type === 'json' ? 'Body is not valid JSON, so it cannot be formatted (variables like {{x}} must be inside quotes to format).' : 'Body is not well-formed XML, so it cannot be formatted.');
          }
        }, title: 'Pretty-print the body (also Shift+Alt+F in the editor)' }, b.type === 'json' ? 'Format JSON' : 'Format XML')));
      }
    } else if (b.type === 'form-urlencoded') {
      b.form = (b.form || []).filter((f) => f.type !== 'file');
      out.append(kvTable(b.form, ['field', 'value']));
    } else if (b.type === 'form-data') {
      b.form = b.form || [];
      out.append(h('div', { class: 'form-data-wrap' }, formDataTable(b.form)),
        h('p', { class: 'muted' }, 'File paths are relative to the workspace folder and are read when you send; contents are never saved in the request file. Files outside the workspace need confirmation on every send. Content-Type "auto" is detected from the file extension; type one to override it for that part. Description is a note for you and is not sent.'));
    } else if (b.type === 'binary') {
      out.append(h('div', { class: 'row' }, h('span', { class: 'w' }, 'File'),
        h('input', { class: 't grow mono', placeholder: 'path/relative/to/workspace.bin', spellcheck: 'false', 'aria-label': 'File path', value: b.file || '', oninput: (e) => { b.file = e.target.value; scheduleSave(); } }),
        h('button', { class: 'btn2', onclick: () => pickFile('binary') }, 'Choose file...')),
        h('p', { class: 'muted' }, 'The whole file is sent as the request body, read at send time. Set a Content-Type header for a specific type.'));
    } else if (b.type === 'graphql') {
      const st = statusLine('json', () => b.variables);
      if (!gql.asked && CM) { gql.asked = true; vscode.postMessage({ type: 'graphqlSchemaCached', request: req }); }
      const queryHost = codeEditor(b.content, 'graphql', 'GraphQL query', (v) => { b.content = v; scheduleGqlSync(); }, gql.schema);
      gql.view = liveViews[liveViews.length - 1] || null;
      out.append(graphqlToolbar(),
        h('div', { class: 'gql' + (gql.open && gql.schema ? ' with-explorer' : '') },
          h('div', null, h('div', { class: 'label' }, 'Query'), queryHost),
          gql.open && gql.schema ? gqlExplorerHost() : null,
          h('div', null, h('div', { class: 'label' }, 'Variables (JSON)'), codeEditor(b.variables, 'json', 'GraphQL variables', (v) => { b.variables = v; st.paint(); clearSendErrorIfValid('json', v); }), st.el)));
      gql.varsView = liveViews[liveViews.length - 1] || null;
    } else {
      out.append(h('p', { class: 'muted' }, 'This request has no body.'));
    }
    return out;
  }

  function headersPane() {
    const table = kvTable(req.headers, ['header', 'value']);
    if (isGrpc() || isSio()) {
      // Fixed lists: added by @grpc/grpc-js and socket.io-client themselves (not computed per request).
      const rows = isGrpc() ? [
        [':method / :scheme / :path / :authority', 'POST, http(s), /package.Service/Method, host:port', 'HTTP/2 pseudo-headers'],
        ['content-type', 'application/grpc', ''],
        ['te', 'trailers', ''],
        ['user-agent', 'grpc-node-js/1.14.7', ''],
        ['grpc-accept-encoding', 'identity,deflate,gzip', ''],
        ['grpc-timeout', '(from the request timeout)', 'deadline'],
      ] : [
        ['Connection / Upgrade', 'Upgrade / websocket', 'WebSocket transport'],
        ['Sec-WebSocket-Key / -Version', '(random) / 13', ''],
        ['query: EIO', '4', 'engine.io protocol version'],
        ['query: transport', 'websocket or polling', 'per Transports setting'],
      ];
      const names = new Set(enabled(req.headers).map((kv) => (kv.name || '').trim().toLowerCase()));
      return h('div', null, table, h('details', { open: '' },
        h('summary', null, `Auto-generated ${isGrpc() ? 'metadata' : 'handshake headers'} (${rows.length})`, h('span', { class: 'muted' }, isGrpc() ? ' - added by gRPC/HTTP/2; read-only. Your entries above are sent as metadata.' : ' - added by the Socket.IO (engine.io) client; read-only.')),
        h('table', { class: 'kv auto', 'aria-label': 'Auto-generated headers' }, h('tbody', null, rows.map(([n, v, note]) => h('tr', { class: names.has(n) ? 'overridden' : '' },
          h('td', { class: 'mono' }, n), h('td', { class: 'mono' }, v), h('td', { class: 'muted' }, names.has(n) ? 'Your header with this name is also sent' : note)))))));
    }
    autoBox = h('div', { class: 'auto-headers' });
    paintAutoHeaders();
    scheduleAutoHeaders();
    const own = new Set((req.headers || []).map((kv) => (kv.name || '').trim().toLowerCase()));
    const inh = (inherited.headers || []).filter((x) => !own.has(x.name.trim().toLowerCase()));
    const inhBox = inherited.error ? h('p', { class: 'warn inherited-headers' }, `Folder settings error: ${inherited.error}`)
      : inh.length ? h('details', { class: 'inherited-headers', open: '' }, h('summary', null, `Inherited from folders (${inh.length})`, h('span', { class: 'muted' }, ' - from _folder.json; add a header with the same name above to replace or disable one.')),
        h('table', { class: 'kv auto', 'aria-label': 'Inherited headers' }, h('tbody', null, inh.map((x) => h('tr', null, h('td', { class: 'mono' }, x.name), h('td', { class: 'muted' }, x.from === '/' ? 'requests folder' : x.from)))))) : null;
    return h('div', null, table, inhBox, autoBox);
  }
  function paintAutoHeaders() {
    if (!autoBox) return;
    const rows = autoRows || [];
    const active = rows.filter((r) => !r.overridden).length;
    const det = h('details', { open: ui.autoOpen ? '' : null, ontoggle: (e) => { ui.autoOpen = e.target.open; persist(); } },
      h('summary', null, `Auto-generated headers (${autoRows ? active : '...'})`,
        h('span', { class: 'muted' }, ' - added when the request is sent; read-only. A header with the same name above replaces one.')),
      autoRows ? h('table', { class: 'kv auto', 'aria-label': 'Auto-generated headers' },
        h('tbody', null, rows.map((r) => h('tr', { class: r.overridden ? 'overridden' : '' },
          h('td', { class: 'mono' }, r.name),
          h('td', { class: 'mono' }, r.value),
          h('td', { class: 'muted' }, r.overridden ? 'Overridden by your header' + (r.note ? ` - ${r.note}` : '') : (r.note || '')))))) : h('p', { class: 'muted' }, 'Loading...'));
    autoBox.replaceChildren(det);
  }

  let certMode = 'pem';
  function authEditor() {
    const a = req.auth;
    const out = h('div', { class: 'pane-body' }, seg(AUTH_TYPES, a.type, (t) => {
      if (t === 'basic') req.auth = { type: 'basic', username: '', password: '' };
      else if (t === 'bearer') req.auth = { type: 'bearer', token: '' };
      else if (t === 'digest') req.auth = { type: 'digest', username: '', password: '' };
      else if (t === 'awsv4') req.auth = { type: 'awsv4', accessKeyId: '', secretAccessKey: '', region: '', service: '' };
      else if (t === 'oauth2') req.auth = { type: 'oauth2', grant: 'client_credentials', tokenUrl: '', clientId: '', clientSecret: '', clientAuth: 'basic' };
      else if (t === 'inherit') req.auth = { type: 'inherit' };
      else if (t === 'ntlm') req.auth = { type: 'ntlm', username: '', password: '' };
      else req.auth = { type: 'none' };
      scheduleSave(); renderRequest();
    }, 'Auth type'));
    const field = (label, key, type) => h('label', { class: 'row' }, h('span', { class: 'w' }, label),
      h('input', { type: type || 'text', class: 't grow mono', spellcheck: 'false', 'aria-label': label, value: a[key] || '', placeholder: key === 'token' || key === 'password' || key === 'clientSecret' || key === 'secretAccessKey' || key === 'sessionToken' ? 'use {{VAR}} from .env for secrets' : key === 'region' ? 'e.g. us-east-1' : key === 'service' ? 'e.g. execute-api, s3, lambda' : '', oninput: (e) => {
        const v = e.target.value;
        if (!v && (key === 'scope' || key === 'audience' || key === 'redirectUri' || key === 'sessionToken' || key === 'domain' || key === 'workstation')) delete a[key]; else a[key] = v;
        scheduleSave();
      } }));
    if (a.type === 'inherit') {
      const ia = inherited.auth;
      out.append(h('p', { class: 'hint inherit-auth' }, inherited.error ? `Folder settings error: ${inherited.error}`
        : ia ? `Uses ${ia.type} auth from ${ia.from === '/' ? 'the requests folder' : ia.from}/_folder.json.` : 'No folder above this request has auth in _folder.json: no auth is sent. Right-click a folder > Edit Folder Settings.'));
    }
    if (a.type === 'basic') out.append(field('Username', 'username'), field('Password', 'password', 'password'));
    if (a.type === 'ntlm') {
      out.append(field('Username', 'username'), field('Password', 'password', 'password'), field('Domain', 'domain'), field('Workstation', 'workstation'),
        h('p', { class: 'muted' }, 'NTLMv2 only (no LM / NTLMv1). Username may be DOMAIN\\user when Domain is empty. The handshake uses one dedicated connection. Not supported by the Go CLI yet.'));
    }
    if (a.type === 'bearer') {
      out.append(field('Token', 'token', 'password'));
      out.append(h('label', { class: 'row' }, h('span', { class: 'w' }, 'Prefix'),
        h('input', { class: 't grow mono', value: a.prefix === undefined ? 'Bearer' : a.prefix, oninput: (e) => { if (e.target.value === 'Bearer') delete a.prefix; else a.prefix = e.target.value; scheduleSave(); } })));
    }
    if (a.type === 'digest') {
      out.append(field('Username', 'username'), field('Password', 'password', 'password'),
        h('p', { class: 'muted' }, 'Sent once without credentials; when the server answers 401 with a Digest challenge (SHA-256 or MD5, qop=auth), the request is repeated once with the computed Authorization header. The password itself is never sent.'));
    }
    if (a.type === 'awsv4') {
      out.append(field('Access key ID', 'accessKeyId'), field('Secret access key', 'secretAccessKey', 'password'), field('Session token (optional)', 'sessionToken', 'password'),
        field('Region', 'region'), field('Service', 'service'),
        h('p', { class: 'muted' }, 'Signed on send (Signature Version 4) over the final method, URL, headers and body bytes. Plainwire does not read ~/.aws or any credential chain; keys come only from this request, usually {{vars}} from .env.'));
    }
    if (a.type === 'oauth2') {
      const code = a.grant === 'authorization_code';
      out.append(h('div', { class: 'row' }, h('span', { class: 'w' }, 'Grant'),
        seg([['client_credentials', 'Client credentials'], ['authorization_code', 'Authorization code (browser)']], a.grant || 'client_credentials', (v) => {
          a.grant = v;
          if (v === 'authorization_code') { a.authUrl = a.authUrl || ''; } else { delete a.authUrl; delete a.redirectUri; delete a.pkce; }
          scheduleSave(); renderRequest();
        }, 'OAuth2 grant')));
      if (code) out.append(field('Authorization URL', 'authUrl'));
      out.append(field('Token URL', 'tokenUrl'), field('Client ID', 'clientId'), field(code ? 'Client secret (optional)' : 'Client secret', 'clientSecret', 'password'),
        field('Scope', 'scope'), field('Audience', 'audience'));
      if (code) {
        const redirect = h('input', { class: 't grow mono', spellcheck: 'false', 'aria-label': 'Redirect URI', value: a.redirectUri || '', placeholder: 'empty = http://127.0.0.1:<random port>/callback',
          oninput: (e) => {
            const v = e.target.value.trim();
            const ok = !v || LOOPBACK_RE.test(v);
            note.textContent = ok ? '' : 'Not saved: must be a loopback URL with a port, e.g. http://127.0.0.1:8765/callback';
            if (!ok) return;
            if (v) a.redirectUri = v; else delete a.redirectUri;
            scheduleSave();
          } });
        const note = h('span', { class: 'note err' });
        const pk = h('input', { type: 'checkbox', 'aria-label': 'PKCE', onchange: (e) => { if (e.target.checked) delete a.pkce; else a.pkce = false; scheduleSave(); } });
        pk.checked = a.pkce !== false;
        out.append(h('label', { class: 'row' }, h('span', { class: 'w' }, 'Redirect URI'), redirect), note,
          h('label', { class: 'row' }, h('span', { class: 'w' }, 'PKCE (S256)'), pk, h('span', { class: 'muted' }, ' recommended; turn off only if the server rejects it')));
      }
      out.append(h('div', { class: 'row' }, h('span', { class: 'w' }, 'Send credentials'),
          seg([['basic', 'Basic auth header'], ['body', 'In request body']], a.clientAuth || 'basic', (v) => { a.clientAuth = v; scheduleSave(); renderRequest(); }, 'Client authentication')),
        h('div', { class: 'label' }, code ? 'Extra authorization parameters' : 'Extra token parameters'));
      a.extraParams = a.extraParams || [];
      out.append(kvTable(a.extraParams, ['parameter', 'value']));
      out.append(h('p', { class: 'muted' }, a.grant === 'authorization_code'
        ? 'On send without a valid token, your browser opens the sign-in page; Plainwire listens on 127.0.0.1 for the redirect (5 minutes). The access token is kept in memory for this VS Code session; a refresh token, if the server gives one, is kept in VS Code SecretStorage (never in files). Sign-in and token hosts are confirmed like any new host. "Plainwire: Clear OAuth2 Tokens" removes both. The CLI cannot sign in and does not send these requests.'
        : 'The token is fetched on send, kept in memory for this VS Code session only (never saved or shown), refreshed when it expires and once after a 401. The token host is confirmed like any new host. Clear it with "Plainwire: Clear OAuth2 Tokens".'));
    }
    if (a.type !== 'none') out.append(h('p', { class: 'muted' }, 'Tip: keep secrets out of git. Put them in .env (e.g. API_TOKEN=...) and reference them as {{API_TOKEN}}.'));
    return out;
  }

  function settingsEditor() {
    return h('div', { class: 'pane-body' },
      h('label', { class: 'row' }, h('span', { class: 'w' }, 'Name'), h('input', { class: 't grow', value: req.name, oninput: (e) => { req.name = e.target.value; scheduleSave(); } })),
      h('p', { class: 'muted' }, 'Expected status, response time and assertions are in the Tests tab.'),
      networkSettings(),
      proxySettingsBox(),
      mockSettings(),
      docsMovedHint());
  }

  // ---------- Docs tab ----------
  // Request docs (schema field `docs`, Markdown). Saved in the request file, so they
  // travel with the collection in git and through import/export. The preview is
  // built from DOM nodes (never innerHTML): raw HTML in the text shows as text.
  function docsMovedHint() {
    return h('p', { class: 'muted' }, 'Notes for this request are on the ',
      h('a', { href: '#', class: 'docs-link', onclick: (e) => { e.preventDefault(); ui.activeTab = 'docs'; persist(); renderRequest(); } }, 'Docs tab'), '.');
  }
  function mdInline(text) {
    const out = [];
    const re = /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
    let last = 0;
    for (const m of String(text).matchAll(re)) {
      const i = m.index || 0;
      if (i > last) out.push(text.slice(last, i));
      if (m[1] !== undefined) out.push(h('code', null, m[1]));
      else if (m[2] !== undefined || m[3] !== undefined) out.push(h('strong', null, m[2] !== undefined ? m[2] : m[3]));
      else if (m[4] !== undefined) out.push(h('em', null, m[4]));
      else {
        const url = m[6];
        out.push(/^https?:\/\//i.test(url)
          ? h('a', { href: '#', class: 'md-link', title: url, onclick: (e) => { e.preventDefault(); vscode.postMessage({ type: 'openLink', url }); } }, m[5])
          : h('span', { class: 'md-link-text', title: url }, m[5]));
      }
      last = i + m[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }
  function renderMarkdown(src) {
    const root = h('div', { class: 'md' });
    const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
    let para = [];
    let list = null;
    const flushPara = () => { if (para.length) root.append(h('p', null, mdInline(para.join(' ')))); para = []; };
    const flushList = () => { if (list) root.append(list); list = null; };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const fence = line.match(/^\s*```\s*([\w+-]*)\s*$/);
      if (fence) {
        flushPara(); flushList();
        const body = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
        root.append(h('pre', { class: 'code-view md-code', 'data-lang': fence[1] || null }, body.join('\n')));
        continue;
      }
      const hd = line.match(/^(#{1,4})\s+(.*)$/);
      if (hd) { flushPara(); flushList(); root.append(h('h' + (hd[1].length + 1), null, mdInline(hd[2]))); continue; }
      const li = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/);
      if (li) {
        flushPara();
        const tag = /\d/.test(li[1]) ? 'ol' : 'ul';
        if (!list || list.tagName.toLowerCase() !== tag) { flushList(); list = h(tag); }
        const task = li[2].match(/^\[( |x|X)\]\s+(.*)$/);
        list.append(task ? h('li', { class: 'task' }, h('input', { type: 'checkbox', disabled: true, checked: task[1] !== ' ' }), ' ', mdInline(task[2])) : h('li', null, mdInline(li[2])));
        continue;
      }
      if (/^\s*>\s?/.test(line)) { flushPara(); flushList(); root.append(h('blockquote', null, mdInline(line.replace(/^\s*>\s?/, '')))); continue; }
      if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) { flushPara(); flushList(); root.append(h('hr')); continue; }
      if (!line.trim()) { flushPara(); flushList(); continue; }
      flushList();
      para.push(line.trim());
    }
    flushPara(); flushList();
    return root;
  }
  // A starting point built from what the request already has (names only, never values).
  function docsTemplate() {
    const lines = [`# ${req.name || 'Request'}`, '', 'What this request does and when to use it.', ''];
    const target = isGrpc() ? ((req.grpc && req.grpc.method) || req.url) : `${req.method || 'GET'} ${req.url || ''}`;
    lines.push('```', target, '```', '');
    const named = (list) => (list || []).filter((x) => x.enabled !== false && x.name).map((x) => x.name);
    const pv = pathVarNames(req.url || '');
    const params = named(req.params);
    if (pv.length || params.length) {
      lines.push('## Parameters', '');
      for (const n of pv) lines.push(`- \`${n}\` (path): `);
      for (const n of params) lines.push(`- \`${n}\` (query): `);
      lines.push('');
    }
    const hd = named(req.headers);
    if (hd.length) { lines.push('## Headers', ''); for (const n of hd) lines.push(`- \`${n}\`: `); lines.push(''); }
    if (req.auth && req.auth.type !== 'none') lines.push('## Auth', '', `Uses ${req.auth.type}. Secrets come from .env, never from this file.`, '');
    lines.push('## Responses', '', '- `200`: ', '');
    return lines.join('\n');
  }
  function docsEditor() {
    const has = !!(req.docs && req.docs.trim());
    if (!ui.docsMode) ui.docsMode = has ? 'preview' : 'edit';
    const mode = has ? ui.docsMode : 'edit';
    const pick = (m) => { ui.docsMode = m; persist(); renderRequest(); };
    const tools = h('div', { class: 'docs-tools' },
      seg([['edit', 'Edit'], ['preview', 'Preview']], mode, pick, 'Docs view'),
      !has ? h('button', { class: 'btn2 docs-template', title: 'Start from the request\'s parameters, headers and auth (names only)', onclick: () => { req.docs = docsTemplate(); ui.docsMode = 'edit'; scheduleSave(); renderRequest(); } }, 'Insert template') : null,
      h('span', { class: 'muted docs-note', title: 'Markdown, saved in the request file and exported with the collection.' }, 'Markdown, saved in the request file and exported with the collection.'));
    if (mode === 'preview') {
      const md = renderMarkdown(req.docs);
      md.addEventListener('dblclick', () => pick('edit'));
      md.setAttribute('title', 'Double-click to edit');
      return h('div', { class: 'pane-body docs' }, tools, md);
    }
    const ta = h('textarea', { class: 't docs-area', rows: '14', spellcheck: 'true', 'aria-label': 'Request docs (Markdown)',
      placeholder: 'Describe this request: what it is for, required parameters, example responses, gotchas.\n\nMarkdown: # heading, **bold**, `code`, - list, ``` code block ```, [link](https://...)' });
    ta.value = req.docs || '';
    ta.addEventListener('input', () => { if (ta.value) req.docs = ta.value; else delete req.docs; scheduleSave(); paintDocsBadge(); });
    return h('div', { class: 'pane-body docs' }, tools, ta);
  }
  function paintDocsBadge() {
    const btn = document.querySelector('.req .subtabs .st[data-tab="docs"]');
    if (!btn) return;
    let n = btn.querySelector('.n');
    if (req.docs && !n) btn.append(h('span', { class: 'n' }, '●'));
    else if (!req.docs && n) n.remove();
  }

  // Per-request network settings (schema: settings.verifySsl / followRedirects / maxRedirects / timeoutMs).
  // Only non-default values are stored.
  function setSetting(k, v) {
    req.settings = req.settings || {};
    if (v === undefined) delete req.settings[k]; else req.settings[k] = v;
    if (!Object.keys(req.settings).length) delete req.settings;
    scheduleSave();
  }
  function intSetting(k, min, max) {
    return (e) => {
      const raw = e.target.value.trim();
      const v = Number(raw);
      if (raw === '') setSetting(k, undefined);
      else if (Number.isInteger(v) && v >= min && v <= max) setSetting(k, v);
    };
  }
  // Proxy is a user-level setting (docs/PROXY.md): shown here with how this URL connects, plus buttons to change it.
  let proxyLine = '';
  function proxySettingsBox() {
    vscode.postMessage({ type: 'proxyInfo', request: req });
    return h('div', { class: 'net-settings proxy-settings' },
      h('div', { class: 'label' }, 'Proxy (all requests, user setting)'),
      h('p', { id: 'proxy-line', class: 'muted' }, proxyLine || 'Checking...'),
      h('div', { class: 'row' },
        h('button', { class: 'btn2', id: 'proxy-open', title: 'Open the plainwire.proxy, proxyBypass and proxyFromEnvironment settings', onclick: () => vscode.postMessage({ type: 'openProxySettings' }) }, 'Proxy settings...'),
        h('button', { class: 'btn2', id: 'proxy-creds', title: 'Store the proxy username and password in VS Code SecretStorage (never in settings or files)', onclick: () => vscode.postMessage({ type: 'setProxyCredentials' }) }, 'Set proxy credentials...')),
      h('p', { class: 'muted small' }, 'HTTP, HTTPS and SOCKS5 proxies. Also uses VS Code http.proxy and HTTPS_PROXY / NO_PROXY. If the proxy fails, nothing is sent directly.'));
  }
  function networkSettings() {
    const st = req.settings || {};
    const tlsOff = st.verifySsl === false;
    const follow = st.followRedirects !== false;
    return h('div', { class: 'net-settings' },
      h('div', { class: 'label' }, 'Network (this request only)'),
      h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: !tlsOff, onchange: (e) => { setSetting('verifySsl', e.target.checked ? undefined : false); renderRequest(); } }),
        h('span', null, 'Verify TLS certificate'), h('span', { class: 'muted' }, 'on by default; the collection runner and CLI honour this too')),
      tlsOff ? h('p', { class: 'banner warn tls-off', role: 'alert' }, '\u26a0 TLS certificate verification is OFF for this request. Anyone on the network path could read or change the traffic, including secrets. Use only for a local or test server you trust; it is saved in the request file, so reviewers see it.') : null,
      h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: follow, onchange: (e) => { setSetting('followRedirects', e.target.checked ? undefined : false); renderRequest(); } }),
        h('span', null, 'Follow redirects'), h('span', { class: 'muted' }, 'off: the 3xx response is shown as-is')),
      follow ? h('label', { class: 'row' }, h('span', { class: 'w' }, 'Max redirects'),
        h('input', { type: 'number', class: 't num', min: '0', max: '50', placeholder: '10', value: st.maxRedirects !== undefined ? String(st.maxRedirects) : '', oninput: intSetting('maxRedirects', 0, 50) }),
        h('span', { class: 'muted' }, '0 to 50')) : null,
      h('label', { class: 'row' }, h('span', { class: 'w' }, 'Timeout (ms)'),
        h('input', { type: 'number', class: 't num', min: '1', max: '3600000', placeholder: 'default', value: st.timeoutMs !== undefined ? String(st.timeoutMs) : '', oninput: intSetting('timeoutMs', 1, 3600000) }),
        h('span', { class: 'muted' }, 'empty: the plainwire.timeoutMs setting (CLI: --timeout)')),
      clientCertSettings(),
      h('p', { class: 'muted' }, 'Host confirmation and redirect safety rules (no https to http, credentials dropped on cross-origin hops) apply whatever these settings are.'));
  }
  // Mock server response (schema: mock.status / headers / body / delayMs).
  function mockSettings() {
    const m = req.mock;
    const box = h('div', { class: 'mock-settings' }, h('div', { class: 'label' }, 'Mock response'),
      h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: !!m, onchange: (e) => {
        if (e.target.checked) req.mock = { status: (req.expect && req.expect.status) || 200 }; else delete req.mock;
        scheduleSave(); renderRequest();
      } }), h('span', null, 'Serve this response from "Plainwire: Start Mock Server"'), h('span', { class: 'muted' }, 'matched by method and URL path; {{variables}} in the path match any value')));
    if (!m) return box;
    box.append(
      h('label', { class: 'row' }, h('span', { class: 'w' }, 'Status'),
        h('input', { type: 'number', class: 't num', min: '100', max: '599', value: String(m.status), 'aria-label': 'Mock status', oninput: (e) => { const v = parseInt(e.target.value, 10); if (v >= 100 && v <= 599) { m.status = v; scheduleSave(); } } }),
        h('span', { class: 'w' }, 'Delay (ms)'),
        h('input', { type: 'number', class: 't num', min: '0', max: '10000', placeholder: '0', value: m.delayMs ? String(m.delayMs) : '', 'aria-label': 'Mock delay', oninput: (e) => { const v = parseInt(e.target.value, 10); if (v > 0 && v <= 10000) m.delayMs = v; else delete m.delayMs; scheduleSave(); } })),
      h('div', { class: 'label' }, 'Mock headers'));
    m.headers = m.headers || [];
    box.append(kvTable(m.headers, ['header', 'value']), h('div', { class: 'label' }, 'Mock body'),
      codeEditor(m.body || '', 'text', 'Mock response body', (v) => { if (v) m.body = v; else delete m.body; }),
      h('p', { class: 'muted' }, 'Content-Type defaults to application/json when the body starts with { or [. The mock server listens on 127.0.0.1 only.'));
    return box;
  }
  function setCert(k, v) {
    const cc = Object.assign({}, (req.settings && req.settings.clientCert) || {});
    if (v) cc[k] = v; else delete cc[k];
    setSetting('clientCert', Object.keys(cc).length ? cc : undefined);
  }
  function clientCertSettings() {
    const cc = (req.settings && req.settings.clientCert) || {};
    const usePfx = !!cc.pfx;
    const pathRow = (label, k, hint) => h('label', { class: 'row' }, h('span', { class: 'w' }, label),
      h('input', { class: 't grow mono', spellcheck: 'false', 'aria-label': label, value: cc[k] || '', placeholder: hint, oninput: (e) => setCert(k, e.target.value.trim()) }),
      h('button', { class: 'ib', title: 'Choose file', 'aria-label': 'Choose ' + label, onclick: () => pickFile('cert:' + k) }, '\u2026'));
    const problems = [];
    if (cc.pfx && (cc.cert || cc.key)) problems.push('use either a PFX file or a certificate + key, not both');
    if (!cc.pfx && !!cc.cert !== !!cc.key) problems.push('certificate and key must both be set');
    return h('div', { class: 'client-cert' },
      h('div', { class: 'label' }, 'Client certificate (mutual TLS)'),
      seg([['pem', 'PEM certificate + key'], ['pfx', 'PFX / PKCS#12']], usePfx ? 'pfx' : 'pem', (v) => {
        const next = Object.assign({}, cc);
        if (v === 'pfx') { delete next.cert; delete next.key; next.pfx = next.pfx || ''; } else { delete next.pfx; }
        for (const k of Object.keys(next)) if (!next[k]) delete next[k];
        setSetting('clientCert', Object.keys(next).length ? next : undefined);
        certMode = v; renderRequest();
      }, 'Client certificate format'),
      (usePfx || certMode === 'pfx') ? pathRow('PFX file', 'pfx', 'e.g. certs/client.p12') : h('div', null, pathRow('Certificate', 'cert', 'e.g. certs/client.crt'), pathRow('Private key', 'key', 'e.g. certs/client.key')),
      h('label', { class: 'row' }, h('span', { class: 'w' }, 'Passphrase'),
        h('input', { type: 'password', class: 't grow mono', 'aria-label': 'Passphrase', value: cc.passphrase || '', placeholder: 'use {{VAR}} from .env', oninput: (e) => setCert('passphrase', e.target.value) })),
      pathRow('Extra CA (optional)', 'ca', 'PEM, added to the system roots'),
      problems.length ? h('p', { class: 'note err' }, 'Not sendable: ' + problems.join('; ') + '.') : null,
      h('p', { class: 'muted' }, isGrpc() ? 'gRPC: PEM certificate + key only (the gRPC library has no PKCS#12) and a grpcs:// URL. Paths are relative to the workspace folder; files elsewhere need confirmation. Contents are never stored or shown.' : 'Paths are relative to the workspace folder; files elsewhere need confirmation on send. Contents are read only when sending and never stored or shown. HTTP and gRPC requests only (not WebSocket, SSE or Socket.IO yet).'));
  }

  // ---------- tests (declarative assertions) ----------
  // drafts: what the user is editing, including incomplete rows. Only valid rows
  // are written to req.expect.assertions (the file format rejects invalid ones).
  let drafts = null;
  let preRunTargets = [];
  // Names (never values) of headers / auth inherited from _folder.json files.
  let inherited = { headers: [] };
  function draftFromAssertion(a) {
    const d = { source: a.source, key: a.source === 'json' ? a.path || '' : a.source === 'header' ? a.name || '' : '', op: a.op, value: '' };
    if ('value' in a && a.value !== undefined) d.value = valueText(a);
    return d;
  }
  function valueText(a) {
    if (a.op === 'type' || a.source !== 'json') return String(a.value);
    if (typeof a.value === 'string') { try { JSON.parse(a.value); return JSON.stringify(a.value); } catch (e) { return a.value; } }
    return JSON.stringify(a.value);
  }
  const SOURCE_LABEL = { json: 'Body JSON path', header: 'Header', body: 'Body text' };
  const OP_LABEL = { notEquals: 'not equals', notExists: 'does not exist', notContains: 'does not contain', type: 'is of type' };
  const needsValue = (op) => op !== 'exists' && op !== 'notExists';
  /** -> { assertion } or { error } */
  function draftToAssertion(d) {
    const a = { source: d.source, op: d.op };
    const missingValue = needsValue(d.op) && d.op !== 'type' && d.value === '';
    if (d.source !== 'body' && !d.key && missingValue) return { error: (d.source === 'json' ? 'JSON path' : 'header name') + ' and Expected are required' };
    if (d.source === 'json') {
      if (!d.key) return { error: 'JSON path is required (e.g. $.data[0].id)' };
      if (!PATH_RE.test(d.key)) return { error: 'path must look like $.data[0].id' };
      a.path = d.key;
    } else if (d.source === 'header') {
      if (!d.key) return { error: 'header name is required' };
      a.name = d.key;
    }
    if (needsValue(d.op)) {
      if (d.op === 'type') {
        if (!JSON_TYPES.includes(d.value)) return { error: 'pick a type' };
        a.value = d.value;
      } else if (d.source === 'json') {
        if (d.value === '') return { error: 'Expected is required' };
        try { a.value = JSON.parse(d.value); } catch (e) { a.value = d.value; }
      } else {
        if (d.value === '') return { error: 'Expected is required' };
        a.value = d.value;
      }
    }
    return { assertion: a };
  }
  function pruneExpect() {
    const e = req.expect;
    if (!e) return;
    if (e.assertions && !e.assertions.length) delete e.assertions;
    if (e.status === undefined && e.maxTimeMs === undefined && !e.assertions) delete req.expect;
  }
  function commitDrafts() {
    const valid = [];
    for (const d of drafts) { const r = draftToAssertion(d); if (r.assertion) valid.push(r.assertion); }
    req.expect = req.expect || {};
    req.expect.assertions = valid;
    pruneExpect();
    changed();
  }
  // ---------- captures (response value -> {{variable}}) ----------
  let capDrafts = null;
  const CAP_VAR_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/;
  function capToDraft(c) { return { var: c.var, source: c.source, key: c.source === 'json' ? c.path || '' : c.source === 'header' ? c.name || '' : '', secret: !!c.secret }; }
  /** -> { capture } or { error } */
  function draftToCapture(d) {
    if (!d.var) return { error: 'variable name is required' };
    if (!CAP_VAR_RE.test(d.var) || ['__proto__', 'constructor', 'prototype'].includes(d.var)) return { error: 'variable: letters, digits, _ . - (start with a letter or _)' };
    const c = { var: d.var, source: d.source };
    if (d.source === 'json') {
      if (!d.key) return { error: 'JSON path is required (e.g. $.token)' };
      if (!PATH_RE.test(d.key)) return { error: 'path must look like $.data[0].id' };
      c.path = d.key;
    } else if (d.source === 'header') {
      if (!d.key.trim()) return { error: 'header name is required' };
      c.name = d.key;
    }
    if (d.secret) c.secret = true;
    return { capture: c };
  }
  function commitCaps() {
    const valid = [];
    for (const d of capDrafts) { const r = draftToCapture(d); if (r.capture) valid.push(r.capture); }
    if (valid.length) req.capture = valid; else delete req.capture;
    changed();
  }
  function capturesEditor() {
    if (!capDrafts) capDrafts = (req.capture || []).map(capToDraft);
    const out = [h('div', { class: 'label' }, 'Capture into variables (after each response; use later as {{name}})')];
    const body = h('tbody');
    capDrafts.forEach((d, i) => {
      const status = h('td', { class: 'note err' });
      const paint = () => { const r = draftToCapture(d); status.textContent = r.error ? 'not saved: ' + r.error : ''; };
      const rerender = () => { commitCaps(); renderRequest(); };
      const varIn = h('input', { class: 'cell mono', spellcheck: 'false', 'aria-label': 'Variable name', placeholder: 'authToken', value: d.var, oninput: (ev) => { d.var = ev.target.value.trim(); paint(); commitCaps(); } });
      const srcSel = h('select', { class: 't', 'aria-label': 'Source', onchange: (ev) => { d.source = ev.target.value; if (d.source === 'status') d.key = ''; rerender(); } },
        ['json', 'header', 'status'].map((x) => h('option', { value: x }, x)));
      srcSel.value = d.source;
      const keyCell = d.source === 'status'
        ? h('span', { class: 'muted' }, 'status code')
        : h('input', { class: 'cell mono', spellcheck: 'false', 'aria-label': d.source === 'json' ? 'JSON path' : 'Header name', placeholder: d.source === 'json' ? '$.token' : 'x-request-id', value: d.key, oninput: (ev) => { d.key = ev.target.value; paint(); commitCaps(); } });
      const sec = h('input', { type: 'checkbox', 'aria-label': 'Secret (mask everywhere)', title: 'Secret: mask this value everywhere. Names like token, secret, password are masked anyway.', onchange: (ev) => { d.secret = ev.target.checked; commitCaps(); } });
      sec.checked = d.secret;
      body.append(h('tr', null, h('td', null, varIn), h('td', null, srcSel), h('td', null, keyCell), h('td', null, sec), status,
        h('td', { class: 'del' }, h('button', { class: 'ib', title: 'Remove capture', 'aria-label': 'Remove capture', onclick: () => { capDrafts.splice(i, 1); rerender(); } }, '\u00d7'))));
      paint();
    });
    if (capDrafts.length) out.push(h('table', { class: 'kv asserts' }, h('thead', null, h('tr', null, h('th', null, 'Variable'), h('th', null, 'Source'), h('th', null, 'Path / header'), h('th', null, 'Secret'), h('th', null, ''), h('th', { class: 'del' }))), body));
    else out.push(h('p', { class: 'muted' }, 'No captures. Capture a token or id from the response for later requests.'));
    out.push(h('div', { class: 'row' }, h('button', { class: 'btn2', onclick: () => { capDrafts.push({ var: '', source: 'json', key: '', secret: false }); renderRequest(); } }, 'Add capture')),
      h('p', { class: 'muted' }, 'Captured values are kept in memory for this VS Code session (per environment), never written to files, and override environment and .env values with the same name. A capture that finds nothing fails the request. Plainwire: Captured Variables lists or clears them.'));
    return out;
  }

  function testsEditor() {
    if (!drafts) drafts = ((req.expect && req.expect.assertions) || []).map(draftFromAssertion);
    const e = req.expect || {};
    const out = h('div', { class: 'pane-body' },
      h('p', { class: 'muted' }, 'Scriptless tests: pick checks from the dropdowns, no JavaScript needed. Saved in this request file under "expect" and run on every send, by the collection runner, the CLI and MCP.'),
      h('label', { class: 'row' }, h('span', { class: 'w' }, 'Status code equals'),
        h('input', { type: 'number', class: 't num', min: '100', max: '599', placeholder: 'any 2xx', 'aria-label': 'Expected status code', value: e.status ? String(e.status) : '', oninput: (ev) => {
          const v = parseInt(ev.target.value, 10);
          req.expect = req.expect || {};
          if (v >= 100 && v <= 599) req.expect.status = v; else delete req.expect.status;
          pruneExpect(); scheduleSave();
        } })),
      h('label', { class: 'row' }, h('span', { class: 'w' }, 'Response time under (ms)'),
        h('input', { type: 'number', class: 't num', min: '1', step: '1', placeholder: 'no limit', value: e.maxTimeMs ? String(e.maxTimeMs) : '', oninput: (ev) => {
          const v = Number(ev.target.value);
          req.expect = req.expect || {};
          if (Number.isInteger(v) && v > 0) req.expect.maxTimeMs = v; else delete req.expect.maxTimeMs;
          pruneExpect(); scheduleSave();
        } })),
      h('div', { class: 'label' }, 'Assertions (all must pass)'));
    const table = h('table', { class: 'kv asserts' });
    const body = h('tbody');
    drafts.forEach((d, i) => {
      const status = h('td', { class: 'note' });
      const paintStatus = () => {
        const r = draftToAssertion(d);
        status.textContent = r.error ? 'not saved: ' + r.error : '';
        status.className = 'note err';
      };
      const rerender = () => { commitDrafts(); renderRequest(); };
      const srcSel = h('select', { class: 't', 'aria-label': 'Source', onchange: (ev) => {
        d.source = ev.target.value;
        if (!ASSERT_OPS[d.source].includes(d.op)) d.op = ASSERT_OPS[d.source][0];
        if (d.source === 'body') d.key = '';
        rerender();
      } }, Object.keys(ASSERT_OPS).map((x) => h('option', { value: x }, SOURCE_LABEL[x] || x)));
      srcSel.value = d.source;
      const keyCell = d.source === 'body'
        ? h('span', { class: 'muted' }, 'response body')
        : h('input', { class: 'cell mono', spellcheck: 'false', 'aria-label': d.source === 'json' ? 'JSON path' : 'Header name', placeholder: d.source === 'json' ? '$.data[0].id' : 'content-type', value: d.key, oninput: (ev) => { d.key = ev.target.value; paintStatus(); commitDrafts(); } });
      const opSel = h('select', { class: 't', 'aria-label': 'Operator', onchange: (ev) => {
        d.op = ev.target.value;
        if (d.op === 'type' && !JSON_TYPES.includes(d.value)) d.value = 'string';
        rerender();
      } }, ASSERT_OPS[d.source].map((x) => h('option', { value: x }, OP_LABEL[x] || x)));
      opSel.value = d.op;
      let valCell;
      if (!needsValue(d.op)) valCell = h('span', { class: 'muted' }, '-');
      else if (d.op === 'type') {
        valCell = h('select', { class: 't', 'aria-label': 'Type', onchange: (ev) => { d.value = ev.target.value; paintStatus(); commitDrafts(); } }, JSON_TYPES.map((x) => h('option', { value: x }, x)));
        valCell.value = d.value;
      } else {
        valCell = h('input', { class: 'cell mono', spellcheck: 'false', 'aria-label': 'Expected value',
          placeholder: d.source === 'json' ? 'JSON value, e.g. 42 or "text"' : 'text or {{VAR}}', value: d.value,
          oninput: (ev) => { d.value = ev.target.value; paintStatus(); commitDrafts(); } });
      }
      body.append(h('tr', null,
        h('td', null, srcSel), h('td', null, keyCell), h('td', null, opSel), h('td', null, valCell), status,
        h('td', { class: 'del' }, h('button', { class: 'ib', title: 'Remove assertion', 'aria-label': 'Remove assertion', onclick: () => { drafts.splice(i, 1); rerender(); } }, '\u00d7'))));
      paintStatus();
    });
    table.append(h('thead', null, h('tr', null, h('th', null, 'Source'), h('th', null, 'Path / header'), h('th', null, 'Check'), h('th', null, 'Expected'), h('th', null, ''), h('th', { class: 'del' }))), body);
    if (!drafts.length) out.append(h('p', { class: 'muted' }, 'No assertions yet. Add one to check a JSON field, a header, or the body text after each send.'));
    out.append(...(drafts.length ? [table] : []),
      h('div', { class: 'row' }, h('button', { class: 'btn2', onclick: () => { drafts.push({ source: 'json', key: '', op: 'equals', value: '' }); renderRequest(); } }, 'Add assertion')),
      h('p', { class: 'muted' }, 'JSON values are parsed as JSON when possible (42, true, "42"), otherwise used as text. Text values may use {{VARS}}. Values of secret-looking headers and fields are masked in results.'),
      ...capturesEditor());
    return out;
  }

  // ---------- WebSocket / SSE: request side ----------
  function topButton() {
    const live = streamConnecting || streamState === 'connecting' || streamState === 'open' || streamState === 'closing';
    if (isGrpc() && streamState === 'open' && streamInfo.clientStreaming) return h('span', { class: 'grpc-stream-btns' },
      h('button', { class: 'btn', 'data-grpc': 'write', title: 'Send the Message tab content as the next stream message (Ctrl+Enter)', onclick: send }, 'Send'),
      h('button', { class: 'btn secondary', 'data-grpc': 'end', title: 'End the request stream (half-close); the server then answers', onclick: () => vscode.postMessage({ type: 'grpcEnd' }) }, 'End stream'),
      h('button', { class: 'btn secondary', title: 'Cancel the call', onclick: () => vscode.postMessage({ type: 'disconnect' }) }, 'Cancel'));
    if (isGrpc()) return live
      ? h('button', { class: 'btn', title: 'Cancel the call', onclick: () => vscode.postMessage({ type: 'disconnect' }) }, 'Cancel')
      : h('button', { class: 'btn', title: 'Invoke (Ctrl+Enter). New hosts are confirmed first.', onclick: send }, 'Invoke');
    return live
      ? h('button', { class: 'btn', title: 'Close the connection', onclick: () => vscode.postMessage({ type: 'disconnect' }) }, streamState === 'open' ? 'Disconnect' : 'Cancel')
      : h('button', { class: 'btn', title: 'Connect (Ctrl+Enter). New hosts are confirmed first.', onclick: send }, 'Connect');
  }
  // Protocol selector (top-left, like Postman's request type). GraphQL is HTTP with a GraphQL body.
  const PROTOCOLS = [['http', 'HTTP'], ['graphql', 'GraphQL'], ['websocket', 'WebSocket'], ['sse', 'SSE'], ['socketio', 'Socket.IO'], ['grpc', 'gRPC']];
  function currentProtocol() {
    if (isWs()) return 'websocket';
    if (isSse()) return 'sse';
    if (isSio()) return 'socketio';
    if (isGrpc()) return 'grpc';
    return req.body && req.body.type === 'graphql' ? 'graphql' : 'http';
  }
  function setProtocol(p) {
    const cur = currentProtocol();
    if (p === cur) return;
    if (p === 'websocket') return setKind('WS');
    if (p === 'sse') return setKind('SSE');
    if (p === 'socketio') return setKind('SIO');
    if (p === 'grpc') return setKind('GRPC');
    const wasStream = isStream();
    if (p === 'graphql') {
      if (wasStream) setKind('POST', true);
      else if (req.method === 'GET' || req.method === 'HEAD') req.method = 'POST';
      const b = req.body;
      req.body = { type: 'graphql', content: b.type === 'graphql' ? b.content || '' : '', variables: b.type === 'graphql' ? b.variables || '' : '' };
      ui.activeTab = 'body'; persist();
    } else {
      // GraphQL -> HTTP keeps the query as a JSON body, so nothing typed is lost.
      if (wasStream) setKind('GET', true);
      else if (req.body.type === 'graphql') {
        const b = req.body;
        let vars;
        try { vars = b.variables && b.variables.trim() ? JSON.parse(b.variables) : undefined; } catch (err) { vars = undefined; }
        req.body = b.content || vars !== undefined ? { type: 'json', content: JSON.stringify(vars !== undefined ? { query: b.content || '', variables: vars } : { query: b.content || '' }, null, 2) } : { type: 'none' };
      }
    }
    saveNow(); renderRequest(); renderResponse();
  }
  function setKind(v, quiet) {
    const done = () => { if (!quiet) { saveNow(); renderRequest(); renderResponse(); } };
    if (v === 'SIO') {
      if (req.protocol === 'grpc') { const g = /^grpc(s?):\/\/([^/?#]+)/i.exec(req.url); if (g) req.url = 'http' + g[1] + '://' + g[2]; }
      if (req.protocol === 'websocket' && /^wss?:\/\//i.test(req.url)) req.url = req.url.replace(/^ws/i, 'http');
      req.protocol = 'socketio'; req.method = 'GET'; delete req.websocket; delete req.grpc;
      if (!['none', 'text', 'json'].includes(req.body.type)) req.body = { type: 'none' };
      delete req.expect; drafts = null; delete req.capture; capDrafts = null;
      ui.activeTab = 'message';
      done();
      return;
    }
    if (req.protocol === 'socketio') { delete req.socketio; delete req.protocol; }
    if (v === 'GRPC') {
      if (req.protocol === 'websocket' && /^wss?:\/\//i.test(req.url)) req.url = req.url.replace(/^ws/i, 'http');
      const m = /^(?:https?|wss?):\/\/([^/?#]+)/i.exec(req.url);
      if (m) req.url = (/^(https|wss):/i.test(req.url) ? 'grpcs://' : 'grpc://') + m[1];
      req.protocol = 'grpc'; req.method = 'GET'; delete req.websocket;
      req.grpc = req.grpc || { service: '', method: '' };
      req.body = { type: 'json', content: req.body.type === 'json' && req.body.content ? req.body.content : '{}' };
      req.params = [];
      delete req.expect; drafts = null; delete req.capture; capDrafts = null;
      ui.activeTab = 'grpc';
      done();
      return;
    }
    if (req.protocol === 'grpc') {
      const m = /^grpcs?:\/\/([^/?#]+)/i.exec(req.url);
      if (m) req.url = (/^grpcs:/i.test(req.url) ? 'https://' : 'http://') + m[1];
      delete req.grpc; delete req.protocol;
      if (v !== 'WS' && v !== 'SSE') { req.method = v; done(); return; }
    }
    if (v === 'WS' || v === 'SSE') {
      req.protocol = v === 'WS' ? 'websocket' : 'sse';
      req.method = 'GET';
      if (v === 'SSE') { req.body = { type: 'none' }; delete req.websocket; }
      else if (!['none', 'text', 'json'].includes(req.body.type)) req.body = { type: 'none' };
      delete req.expect; drafts = null; delete req.capture; capDrafts = null;
      if (v === 'WS' && /^https?:\/\//i.test(req.url)) req.url = req.url.replace(/^http/i, 'ws');
      if (v === 'SSE' && /^wss?:\/\//i.test(req.url)) req.url = req.url.replace(/^ws/i, 'http');
    } else {
      if (req.protocol === 'websocket' && /^wss?:\/\//i.test(req.url)) req.url = req.url.replace(/^ws/i, 'http');
      delete req.protocol; delete req.websocket;
      req.method = v;
    }
    done();
  }

  function grpcMessageEditor() {
    if (req.body.type !== 'json') req.body = { type: 'json', content: req.body.content || '{}' };
    const out = h('div', { class: 'pane-body' });
    const st = statusLine('json', () => req.body.content);
    out.append(codeEditor(req.body.content, 'json', 'gRPC request message (JSON)', (v) => { req.body.content = v; st.paint(); clearSendErrorIfValid('json', v); }), st.el,
      h('div', { class: 'row' },
        CM ? h('button', { class: 'btn2', onclick: () => {
          try { req.body.content = CM.formatJson(req.body.content || ''); scheduleSave(); renderRequest(); } catch (err) { showError('Message is not valid JSON, so it cannot be formatted.'); }
        } }, 'Format JSON') : null),
      h('p', { class: 'muted' }, 'Proto3 JSON: field names in lowerCamelCase or as written in the .proto, enums by name, int64 as strings. {{VARS}} are substituted on Invoke. Fields the method does not have are shown as warnings in the timeline before the call.'));
    return out;
  }

  /** Row 1 method dropdown for gRPC: service/method from reflection or proto files, plus Refresh. */
  function grpcMethodSelect() {
    const g = req.grpc || {};
    const methods = (grpcList && grpcList.methods) || [];
    const cur = g.service && g.method ? g.service + '/' + g.method : '';
    const opts = [h('option', { value: '' }, grpcLoading ? 'Loading methods...' : grpcList && grpcList.error ? 'Methods: error (see gRPC tab)' : methods.length ? 'Choose a method' : cur ? '' : 'No methods loaded')];
    const bySvc = new Map();
    for (const m of methods) { if (!bySvc.has(m.service)) bySvc.set(m.service, []); bySvc.get(m.service).push(m); }
    for (const [svc, list] of bySvc) {
      opts.push(h('optgroup', { label: svc }, list.map((m) => {
        return h('option', { value: m.service + '/' + m.method, title: m.kind || '' }, m.method + (m.kind && m.kind !== 'unary' ? ` (${m.kind})` : ''));
      })));
    }
    if (cur && !methods.some((m) => m.service + '/' + m.method === cur)) opts.push(h('option', { value: cur }, cur));
    opts.push(h('option', { value: '__refresh__' }, '↻ Refresh methods'));
    const sel = h('select', { class: 't grpc-method', id: 'grpc-method', 'aria-label': 'gRPC method', title: cur || 'gRPC service/method', onchange: (e) => {
      const v = e.target.value;
      if (v === '__refresh__') { grpcRefresh(false); renderRequest(); return; }
      if (!v) return;
      const i = v.lastIndexOf('/');
      req.grpc = Object.assign({}, req.grpc || {}, { service: v.slice(0, i), method: v.slice(i + 1) });
      saveNow(); renderRequest();
    } }, opts);
    sel.value = cur;
    return sel;
  }

  function grpcEditor() {
    req.grpc = req.grpc || { service: '', method: '' };
    const g = req.grpc;
    const NAME = /^[A-Za-z_][A-Za-z0-9_.]*$/;
    const PATHOK = (p) => p && !/^[\\/]/.test(p) && !/^[A-Za-z]:/.test(p) && !p.split(/[\\/]/).includes('..');
    const note = h('span', { class: 'note err' });
    const nameField = (label, key, ph) => h('label', { class: 'row' }, h('span', { class: 'w' }, label),
      h('input', { class: 't grow mono', spellcheck: 'false', 'aria-label': label, placeholder: ph, value: g[key] || '', oninput: (e) => {
        const v = e.target.value.trim();
        if (v && !NAME.test(v)) { note.textContent = `Not saved: ${label} must look like ${ph}`; return; }
        note.textContent = ''; g[key] = v; scheduleSave(); refreshCounts();
      } }));
    const listField = (label, key, ph) => h('label', { class: 'row' }, h('span', { class: 'w' }, label),
      h('input', { class: 't grow mono', spellcheck: 'false', 'aria-label': label, placeholder: ph, value: (g[key] || []).join(', '), oninput: (e) => {
        const list = e.target.value.split(',').map((x) => x.trim()).filter(Boolean);
        if (!list.every(PATHOK)) { note.textContent = `Not saved: ${label} must be workspace-relative paths (no .., not absolute)`; return; }
        note.textContent = ''; if (list.length) g[key] = list; else delete g[key]; scheduleSave(); grpcAutoLoad();
      } }));
    const methods = (grpcList && grpcList.methods) || [];
    const fromProto = !!(g.protoFiles && g.protoFiles.length);
    const statusText = grpcLoading ? `Loading methods from ${fromProto ? 'proto files' : 'server reflection'}...`
      : grpcList && grpcList.needsConfirm ? 'Not loaded automatically: this host is not trusted yet. Press Refresh to confirm it and load the methods.'
      : grpcList && grpcList.error ? ''
      : grpcList ? `${methods.length} method${methods.length === 1 ? '' : 's'} from ${grpcList.source || (fromProto ? 'proto files' : 'server reflection')}.`
      : req.url.trim() ? 'Methods not loaded yet.' : 'Enter grpc://host:port to load methods.';
    const out = h('div', { class: 'pane-body' },
      h('div', { class: 'row' },
        h('span', { class: 'w' }, 'Method'),
        h('span', { class: 'mono grow', id: 'grpc-current' }, g.service && g.method ? g.service + '/' + g.method : 'none chosen (use the method dropdown next to the URL)'),
        h('button', { class: 'btn2', id: 'grpc-refresh', title: 'Reload services and methods (server reflection or proto files). Works in any state; new hosts are confirmed first.', onclick: () => { grpcRefresh(false); renderRequest(); } }, '↻ Refresh')),
      h('p', { class: 'muted', id: 'grpc-status' }, statusText));
    if (grpcList && grpcList.error) out.append(h('p', { class: 'err', id: 'grpc-error' }, grpcList.error + ' Press Refresh to retry, or set the service definition below.'));
    for (const w of (grpcList && grpcList.warnings) || []) out.append(h('p', { class: 'muted' }, '⚠ ' + w));
    const def = h('details', { class: 'grpc-def', open: fromProto || (!!grpcList && !!grpcList.error) },
      h('summary', null, 'Service definition', h('span', { class: 'muted' }, fromProto ? ' (proto files)' : ' (server reflection)')),
      h('p', { class: 'muted' }, 'Empty proto files = use server reflection (grpc.reflection v1, then v1alpha). Proto files are read from this workspace only.'),
      listField('Proto files', 'protoFiles', 'protos/greeter.proto'), listField('Import paths', 'importPaths', 'protos'),
      h('div', { class: 'label' }, 'Manual service / method (when the list cannot be loaded)'),
      nameField('Service', 'service', 'helloworld.Greeter'), nameField('Method', 'method', 'SayHello'), note);
    const comp = h('select', { class: 't', 'data-grpc': 'compression', 'aria-label': 'Request compression', onchange: (e) => { if (e.target.value === 'none') delete g.compression; else g.compression = e.target.value; scheduleSave(); } },
      [['none', 'None'], ['gzip', 'gzip'], ['deflate', 'deflate']].map(([v, l]) => h('option', { value: v }, l)));
    comp.value = g.compression || 'none';
    out.append(def,
      h('label', { class: 'row' }, h('span', { class: 'w' }, 'Compression'), comp, h('span', { class: 'muted' }, ' request messages (grpc-encoding); responses are decompressed automatically')),
      h('div', { class: 'row' }, h('span', { class: 'w' }, 'Health'),
        h('button', { class: 'btn2', 'data-grpc': 'health', title: 'Call grpc.health.v1.Health/Check for the chosen service (or the whole server when none). New hosts are confirmed first.', onclick: () => vscode.postMessage({ type: 'grpcHealth', request: req }) }, 'Health check'),
        h('span', { class: 'muted' }, ' result appears in the timeline')),
      h('p', { class: 'muted' }, 'URL: grpc://host:port (plaintext) or grpcs://host:port (TLS). Headers are sent as metadata. Unary, server-, client- and bidi-streaming calls are supported. Client certificates (mTLS, PEM) are set in Settings.'));
    return out;
  }

  function messageEditor() {
    const b = req.body;
    const mode = b.type === 'json' ? 'json' : 'text';
    const out = h('div', { class: 'pane-body' }, seg([['text', 'Text'], ['json', 'JSON']], mode, (t) => {
      req.body = { type: t, content: b.content || '' };
      scheduleSave(); renderRequest();
    }, 'Message format'));
    if (isSio()) {
      const so = req.socketio || {};
      const note = h('span', { class: 'muted' }, 'default "message"');
      out.append(h('label', { class: 'row' }, h('span', { class: 'w' }, 'Event'),
        h('input', { class: 't grow mono', spellcheck: 'false', 'aria-label': 'Event name', placeholder: 'message', value: so.event || '', oninput: (e) => {
          const v = e.target.value;
          const bad = v && (v.length > 200 || /[\0\r\n]/.test(v) || SIO_RESERVED.includes(v));
          note.className = bad ? 'err' : 'muted';
          note.textContent = bad ? 'not saved: reserved or invalid event name' : 'default "message"';
          if (bad) return;
          req.socketio = Object.assign({}, req.socketio || {}); if (v) req.socketio.event = v; else delete req.socketio.event;
          if (!req.socketio.event && !req.socketio.path) delete req.socketio;
          scheduleSave();
        } }), note));
    }
    const st = statusLine(mode, () => req.body.content);
    out.append(codeEditor(b.content, mode, mode === 'json' ? 'JSON message' : 'Text message', (v) => {
      if (req.body.type === 'none') req.body.type = 'text';
      req.body.content = v; st.paint(); clearSendErrorIfValid(mode, v);
    }), st.el);
    const open = streamState === 'open';
    out.append(h('div', { class: 'row' },
      h('button', { class: 'btn', disabled: !open, title: open ? (isSio() ? 'Emit this event (Ctrl+Enter)' : 'Send this message (Ctrl+Enter)') : 'Connect first', onclick: sendMessage }, isSio() ? 'Emit' : 'Send message'),
      isSio() ? null : h('button', { class: 'btn2', disabled: !open, title: 'Send a WebSocket ping frame', onclick: () => { clearStaleNotConnected(true); vscode.postMessage({ type: 'wsPing' }); } }, 'Ping'),
      mode === 'json' && CM ? h('button', { class: 'btn2', onclick: () => {
        try { req.body.content = CM.formatJson(req.body.content || ''); scheduleSave(); renderRequest(); } catch (err) { showError('Message is not valid JSON, so it cannot be formatted.'); }
      } }, 'Format JSON') : null,
      h('span', { id: 'conn-label', class: 'muted' }, open ? 'Connected' : 'Not connected')));
    out.append(h('p', { class: 'muted' }, isSio()
      ? 'Emits the event with one argument: the JSON value, or the text as a string (an empty JSON draft emits no argument). {{VARS}} are substituted when you emit; secret-looking variables are masked in the timeline. Every event the server sends appears in the timeline with its name.'
      : 'The message draft is saved in the request file. {{VARS}} are substituted when you send; secret-looking variables are masked in the timeline. Pings from the server are answered automatically.'));
    return out;
  }

  function streamSettingsEditor() {
    const st = req.settings || {};
    const tlsOff = st.verifySsl === false;
    const out = h('div', { class: 'pane-body' },
      h('label', { class: 'row' }, h('span', { class: 'w' }, 'Name'), h('input', { class: 't grow', value: req.name, oninput: (e) => { req.name = e.target.value; scheduleSave(); } })));
    if (isWs()) {
      const subs = (req.websocket && req.websocket.subprotocols) || [];
      const note = h('span', { class: 'muted' }, 'comma-separated, offered in order (Sec-WebSocket-Protocol)');
      out.append(h('label', { class: 'row' }, h('span', { class: 'w' }, 'Subprotocols'),
        h('input', { class: 't grow mono', spellcheck: 'false', placeholder: 'e.g. graphql-transport-ws, chat.v1', value: subs.join(', '), oninput: (e) => {
          const list = e.target.value.split(',').map((x) => x.trim()).filter(Boolean);
          const valid = list.every((x) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(x)) && new Set(list).size === list.length;
          note.className = valid ? 'muted' : 'err';
          note.textContent = valid ? 'comma-separated, offered in order (Sec-WebSocket-Protocol)' : 'not saved: names must be unique tokens (letters, digits, . - _ etc., no spaces)';
          if (!valid) return;
          if (list.length) req.websocket = { subprotocols: list }; else delete req.websocket;
          scheduleSave();
        } }), note));
    }
    if (isSio()) {
      const so = req.socketio || {};
      const note = h('span', { class: 'muted' }, 'Engine.IO path on the server, default /socket.io');
      out.append(h('label', { class: 'row' }, h('span', { class: 'w' }, 'Path'),
        h('input', { class: 't grow mono', spellcheck: 'false', placeholder: '/socket.io', value: so.path || '', oninput: (e) => {
          const v = e.target.value.trim();
          const bad = v && !/^\/[A-Za-z0-9._~!$&'()*+,;=:@%\/-]*$/.test(v);
          note.className = bad ? 'err' : 'muted';
          note.textContent = bad ? 'not saved: must start with / and contain no spaces' : 'Engine.IO path on the server, default /socket.io';
          if (bad) return;
          req.socketio = Object.assign({}, req.socketio || {}); if (v) req.socketio.path = v; else delete req.socketio.path;
          if (!req.socketio.event && !req.socketio.path) delete req.socketio;
          scheduleSave();
        } }), note));
    }
    out.append(h('div', { class: 'label' }, 'Network (this request only)'),
      h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: !tlsOff, onchange: (e) => { setSetting('verifySsl', e.target.checked ? undefined : false); renderRequest(); } }),
        h('span', null, 'Verify TLS certificate'), h('span', { class: 'muted' }, isWs() ? 'wss:// only; on by default' : 'on by default')),
      tlsOff ? h('p', { class: 'banner warn tls-off', role: 'alert' }, '\u26a0 TLS certificate verification is OFF for this connection. Anyone on the network path could read or change every message, including secrets. Use only for a local or test server you trust; it is saved in the request file, so reviewers see it.') : '',
      isSse() ? h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: st.followRedirects !== false, onchange: (e) => { setSetting('followRedirects', e.target.checked ? undefined : false); renderRequest(); } }),
        h('span', null, 'Follow redirects'), h('span', { class: 'muted' }, 'same safety rules as HTTP sends')) : '',
      h('label', { class: 'row' }, h('span', { class: 'w' }, 'Connect timeout (ms)'),
        h('input', { type: 'number', class: 't num', min: '1', max: '3600000', placeholder: 'default', value: st.timeoutMs !== undefined ? String(st.timeoutMs) : '', oninput: intSetting('timeoutMs', 1, 3600000) }),
        h('span', { class: 'muted' }, isWs() ? 'time allowed to open the connection; an open connection never times out' : 'time allowed until response headers; the stream itself never times out')),
      h('p', { class: 'muted' }, isSio()
        ? 'Socket.IO uses the WebSocket transport only (no long-polling) and does not reconnect automatically. The namespace is the URL path. The CLI and the collection runner skip Socket.IO requests for now.'
        : isWs()
        ? 'WebSocket redirects are never followed (credentials must not travel to another host). The CLI and the collection runner skip WebSocket requests for now.'
        : 'No automatic reconnect: the server\'s retry hint is shown, press Connect to reconnect (new hosts are confirmed again). The CLI and the collection runner skip SSE requests for now.'),
      isGrpc() ? clientCertSettings() : '',
      docsMovedHint());
    return out;
  }

  // ---------- WebSocket / SSE: timeline ----------
  function fmtTime(ms) {
    const d = new Date(ms);
    const p = (n, w) => String(n).padStart(w || 2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
  }
  const KIND_LABEL = { sent: 'sent', received: 'recv', ping: 'ping', pong: 'pong', open: 'open', close: 'close', error: 'error', info: 'info', event: 'event' };
  function tlMatches(e) {
    if (tl.dir === 'sent' && e.dir !== 'out') return false;
    if (tl.dir === 'received' && e.dir !== 'in') return false;
    if (tl.dir === 'messages' && !['sent', 'received', 'event'].includes(e.kind)) return false;
    if (!tl.q) return true;
    const q = tl.q.toLowerCase();
    return (e.text || '').toLowerCase().includes(q) || (e.event || '').toLowerCase().includes(q) || (e.id || '').toLowerCase().includes(q);
  }
  function tlText(e) {
    const head = [fmtTime(e.at), e.dir === 'out' ? '>>' : e.dir === 'in' ? '<<' : '--', KIND_LABEL[e.kind] || e.kind];
    if (e.event) head.push(`event=${e.event}`);
    if (e.id !== undefined) head.push(`id=${e.id}`);
    if (e.retry !== undefined) head.push(`retry=${e.retry}`);
    if (e.size !== undefined) head.push(fmtSize(e.size));
    return head.join(' ') + (e.text ? '\n' + e.text : '');
  }
  function tlBody(e) {
    const text = e.text || '';
    if ((e.kind === 'received' || e.kind === 'sent' || e.kind === 'event') && /^\s*[[{]/.test(text) && text.length < 200000) {
      try { return highlightJson(JSON.stringify(JSON.parse(text), null, 2)); } catch (err) { /* not json */ }
    }
    return h('pre', { class: 'code-view' }, text);
  }
  function tlRow(e) {
    const meta = [];
    if (e.event) meta.push(h('span', { class: 'tl-ev' }, e.event));
    if (e.id !== undefined) meta.push(h('span', { class: 'muted' }, 'id ' + e.id));
    if (e.retry !== undefined) meta.push(h('span', { class: 'muted' }, 'retry ' + e.retry + ' ms'));
    if (e.size !== undefined) meta.push(h('span', { class: 'muted' }, fmtSize(e.size)));
    if (e.truncated) meta.push(h('span', { class: 'warn' }, 'truncated for display'));
    const arrow = e.dir === 'out' ? '\u2191' : e.dir === 'in' ? '\u2193' : '\u2022';
    if (e.binary) return binaryRow(e, arrow, meta);
    return h('div', { class: 'tl-row k-' + e.kind, role: 'listitem' },
      h('div', { class: 'tl-head' },
        h('span', { class: 'tl-dir', title: e.dir === 'out' ? 'sent' : e.dir === 'in' ? 'received' : '' }, arrow),
        h('span', { class: 'tl-kind' }, KIND_LABEL[e.kind] || e.kind),
        h('span', { class: 'muted mono' }, fmtTime(e.at)), ...meta,
        h('span', { class: 'grow' }),
        e.text ? h('button', { class: 'ib', title: 'Copy this entry', onclick: () => vscode.postMessage({ type: 'copy', text: e.text }) }, 'Copy') : null),
      e.text ? tlBody(e) : null);
  }
  // Binary frames: "Message" (decoded UTF-8 text / pretty JSON) or "Hexdump" (offset, hex, ASCII), like Postman.
  const binView = new WeakMap();
  function binaryRow(e, arrow, meta) {
    const canText = !!e.utf8;
    const view = binView.get(e) || (canText ? 'text' : 'hex');
    meta.push(h('span', { class: 'tl-bin muted', title: canText ? 'Binary frame containing UTF-8 text' : 'Binary frame' }, canText ? 'binary (UTF-8)' : 'binary'));
    const body = view === 'hex'
      ? h('pre', { class: 'code-view hexdump' }, e.hex || 'Hexdump hidden: the frame contains a masked secret.')
      : tlBody(e);
    const toggle = canText && e.hex
      ? seg([['text', 'Message'], ['hex', 'Hexdump']], view, (v) => { binView.set(e, v); row.replaceWith(tlRow(e)); }, 'Binary frame view')
      : null;
    const row = h('div', { class: 'tl-row k-' + e.kind, role: 'listitem' },
      h('div', { class: 'tl-head' },
        h('span', { class: 'tl-dir', title: e.dir === 'out' ? 'sent' : e.dir === 'in' ? 'received' : '' }, arrow),
        h('span', { class: 'tl-kind' }, KIND_LABEL[e.kind] || e.kind),
        h('span', { class: 'muted mono' }, fmtTime(e.at)), ...meta,
        h('span', { class: 'grow' }), toggle,
        h('button', { class: 'ib', title: view === 'hex' ? 'Copy the hexdump' : 'Copy this message', onclick: () => vscode.postMessage({ type: 'copy', text: view === 'hex' ? (e.hex || '') : e.text }) }, 'Copy')),
      body);
    return row;
  }
  function stateLabel() {
    if (streamConnecting) return ['Preparing...', 'redir'];
    return { connecting: ['Connecting...', 'redir'], open: ['Connected', 'ok'], closing: ['Closing...', 'redir'], closed: ['Disconnected', 'muted'] }[streamState] || [streamState, 'muted'];
  }
  function countsText() {
    const out = timeline.filter((e) => e.kind === 'sent').length;
    const inn = timeline.filter((e) => e.kind === 'received' || e.kind === 'event').length;
    return isDuplex() || isGrpc() ? `${out} sent, ${inn} received` : `${inn} events`;
  }
  function paintCounts() { const el = document.getElementById('tl-counts'); if (el) el.textContent = countsText(); }
  function gqlSubShown() { return !!(req && req.body && req.body.type === 'graphql' && !isStream() && gql.subView); }
  function renderTimeline() {
    const sec = document.getElementById('resp');
    const [label, cls] = stateLabel();
    const bar = h('div', { class: 'statusbar' },
      h('span', { class: 'status st-' + cls }, label),
      h('span', { class: 'muted' }, gqlSubShown() ? 'GraphQL subscription' : isWs() ? 'WebSocket' : isSio() ? 'Socket.IO' : isGrpc() ? 'gRPC' + (req.grpc && req.grpc.method ? ' ' + req.grpc.service + '/' + req.grpc.method : '') : 'SSE'),
      streamInfo.protocol ? h('span', { class: 'muted' }, 'subprotocol ', h('code', null, streamInfo.protocol)) : null,
      h('span', { id: 'tl-counts', class: 'muted' }, countsText()),
      h('span', { class: 'muted' }, 'env ', envName || 'none'),
      streamInfo.tlsOff ? h('span', { class: 'warn tls-off', title: 'settings.verifySsl = false' }, '\u26a0 TLS verification OFF') : null,
      h('span', { class: 'grow' }));
    const search = h('input', { id: 'tl-q', class: 't', type: 'search', placeholder: 'Filter text', 'aria-label': 'Filter timeline', value: tl.q, oninput: (e) => { tl.q = e.target.value; paintTimeline(); } });
    const dirs = isDuplex() ? [['all', 'All'], ['messages', 'Messages'], ['sent', 'Sent'], ['received', 'Received']] : [['all', 'All'], ['messages', 'Events']];
    const tools = h('div', { class: 'tl-tools' }, search,
      seg(dirs, tl.dir, (d) => { tl.dir = d; renderTimeline(); }, 'Show'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn2', title: 'Copy the shown entries (masked)', onclick: () => vscode.postMessage({ type: 'copy', text: timeline.filter(tlMatches).map(tlText).join('\n\n') }) }, 'Copy all'),
      h('button', { class: 'btn2', title: 'Clear the timeline (memory only)', onclick: () => vscode.postMessage({ type: 'clearTimeline' }) }, 'Clear'));
    const list = h('div', { id: 'tl', class: 'tl', role: 'list', 'aria-label': 'Message timeline' });
    sec.replaceChildren(h('div', { class: 'tl-sticky' }, bar, tools), list);
    paintTimeline();
  }
  function paintTimeline() {
    const list = document.getElementById('tl');
    if (!list) return;
    const shown = timeline.filter(tlMatches);
    if (!shown.length) {
      list.replaceChildren(h('p', { class: 'muted pad' }, timeline.length ? 'No entries match the filter.'
        : isSio() ? 'Connect to open the Socket.IO connection. Emitted and received events appear here with their names (memory only, secrets masked).'
        : isWs() ? 'Connect to open the WebSocket. Sent and received messages, pings, pongs and the close code appear here (memory only, secrets masked).'
          : 'Connect to start the event stream. Events (event, id, data, retry) appear here (memory only, secrets masked).'));
      return;
    }
    list.replaceChildren(...shown.slice(-500).map(tlRow));
    if (shown.length > 500) list.prepend(h('p', { class: 'muted pad' }, `Showing the last 500 of ${shown.length} entries. Use the filter or Copy all.`));
    const sc = document.getElementById('resp'); sc.scrollTop = sc.scrollHeight;
  }
  function appendTimeline(e) {
    timeline.push(e);
    if (timeline.length > MAX_TL) timeline.splice(0, timeline.length - MAX_TL);
    const list = document.getElementById('tl');
    if (!list || !(isStream() || gqlSubShown())) return;
    if (!tlMatches(e)) return;
    const sc = document.getElementById('resp');
    const atBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 40;
    const empty = list.querySelector(':scope > p.muted');
    if (empty && !list.querySelector('.tl-row')) empty.remove();
    list.append(tlRow(e));
    while (list.querySelectorAll('.tl-row').length > 500) list.querySelector('.tl-row').remove();
    if (atBottom) sc.scrollTop = sc.scrollHeight;
  }

  // ---------- request section ----------
  /** Drop a "Not connected..." banner once the stream is open (or on any new user action while open). */
  function clearStaleNotConnected(force) {
    if (streamState !== 'open' && !force) return;
    const eb = document.getElementById('err');
    if (eb && /^Not connected/.test(eb.textContent || '')) showError('');
  }
  function showError(msg) {
    const el = document.getElementById('err');
    if (el) { el.textContent = msg; el.hidden = !msg; }
  }
  // Banners that refused a message/send because of its content. They describe the message as it was,
  // so they go once the message is fixed, retried, or a later send goes out.
  const SEND_ERR_RE = /^(Not sent:|Not subscribed:|Body is not valid JSON|Body is not well-formed XML|Message not sent:|Message is empty\.|Message is not valid JSON|No open client stream\.)/;
  function clearSendError(re) {
    const el = document.getElementById('err');
    if (el && !el.hidden && (re || SEND_ERR_RE).test(el.textContent || '')) showError('');
  }
  /** On a message edit: drop a stale send-error banner once the message would be accepted. */
  function clearSendErrorIfValid(mode, text) {
    const t = String(text || '');
    if (!t.trim()) return;
    // Nothing to validate (text): the edit only fixes an empty-message refusal; an unresolved {{var}} stays.
    if (mode !== 'json' && mode !== 'xml') { clearSendError(/^Message is empty\./); return; }
    // With a {{var}} the JSON is only checked after substitution: drop just the syntax refusal.
    if (mode === 'json' && /\{\{/.test(t)) { clearSendError(/not valid JSON|invalid JSON/i); return; }
    let ok = true;
    if (CM) ok = !problemFor(mode, t);
    if (ok && mode === 'json') {
      let v; try { v = JSON.parse(t); } catch (e) { ok = false; }
      // Valid JSON that is not an object still fails a "must be a JSON object" refusal.
      if (ok && (!v || typeof v !== 'object' || Array.isArray(v))) { clearSendError(/not valid JSON|invalid JSON/i); return; }
    }
    if (ok) clearSendError();
  }

  /** Secondary request actions for row 2 and its overflow menu (protocol-aware). */
  function secondaryActions() {
    const out = [{ id: 'save', label: 'Save', title: 'Save now (saves automatically)', run: saveNow }];
    if (!isDuplex() && !isGrpc()) {
      out.push({ id: 'curl', label: 'Copy as cURL', title: 'Copy this request as a cURL command ({{VARS}} stay unresolved, so secrets never reach the clipboard)', opt: 2, run: () => vscode.postMessage({ type: 'copyCurl', request: req }) });
      out.push({ id: 'snippet', label: 'Snippets', title: 'Copy as a code snippet: cURL, JavaScript fetch, Python requests or Go net/http ({{VARS}} stay unresolved)', opt: 3, run: () => vscode.postMessage({ type: 'copySnippet', request: req }) });
    }
    if (isGrpc()) out.push({ id: 'grpcurl', label: 'Copy as grpcurl', title: 'Copy this call as a grpcurl command ({{VARS}} stay unresolved, so secrets never reach the clipboard)', opt: 2, run: () => vscode.postMessage({ type: 'copyGrpcurl', request: req }) });
    if (!isStream() && !isGrpc()) out.push({ id: 'load', label: 'Load Test', title: 'Open the load test panel for this request', opt: 1, run: () => vscode.postMessage({ type: 'loadTest', request: req }) });
    else if (isWs()) out.push({ id: 'load', label: 'Load Test', title: 'WebSocket load test: many connections sending this message on an interval (connections, messages, echo latency)', opt: 1, run: () => vscode.postMessage({ type: 'loadTest', request: req }) });
    if (!isStream()) out.push({ id: 'cookies', label: 'Cookies', title: 'View, edit or clear stored cookies for the active environment', menuOnly: true, run: () => vscode.postMessage({ type: 'cookies' }) });
    out.push({ id: 'open', label: 'Open request file', title: 'Open the request JSON file', menuOnly: true, run: () => vscode.postMessage({ type: 'openFile' }) });
    return out;
  }

  function renderRequest() {
    const sec = document.getElementById('req');
    destroyViews();
    if (!req) { sec.replaceChildren(h('p', { class: 'muted pad' }, 'Loading...')); return; }
    const proto = currentProtocol();
    const protoSel = h('select', { class: 't proto', id: 'proto', 'aria-label': 'Protocol', title: 'Request type: HTTP, GraphQL, WebSocket, Server-Sent Events, Socket.IO or gRPC', onchange: (e) => setProtocol(e.target.value) },
      PROTOCOLS.map(([id, label]) => h('option', { value: id }, label)));
    protoSel.value = proto;
    const methodSel = proto === 'http' || proto === 'graphql'
      ? h('select', { class: 't method m ' + req.method, 'aria-label': 'HTTP method', title: 'HTTP method', onchange: (e) => setKind(e.target.value) },
        METHODS.map((m) => h('option', { value: m, class: 'm ' + m }, m)))
      : null;
    if (methodSel) methodSel.value = req.method;
    const grpcSel = isGrpc() ? grpcMethodSelect() : null;
    urlInput = h('input', { id: 'url', class: 'url', 'aria-label': 'URL', placeholder: isWs() ? 'wss://api.example.com/socket or {{wsUrl}}' : isSio() ? 'http://localhost:3000/namespace or {{sioUrl}}' : isGrpc() ? 'grpc://localhost:50051 or grpcs://api.example.com:443' : isSse() ? 'https://api.example.com/events' : 'https://api.example.com/items or {{baseUrl}}/items', value: req.url, spellcheck: 'false', autocomplete: 'off',
      oninput: (e) => { req.url = e.target.value; paintUrl(); scheduleSave(); if (ui.activeTab === 'params') paintPathParams(); if (isGrpc()) grpcAutoLoad(); },
      onscroll: () => { urlHl.scrollLeft = urlInput.scrollLeft; },
      onkeyup: () => { urlHl.scrollLeft = urlInput.scrollLeft; },
      onmousemove: urlHover,
      onclick: (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        const name = varAtCaret(urlInput.value, urlInput.selectionStart || 0);
        const v = name && varInfo.get(name);
        if (name && (!v || !v.resolved)) { e.preventDefault(); addVariable(name); }
      },
      onblur: () => gqlAutoFetch(),
      onpaste: () => setTimeout(gqlAutoFetch, 0),
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } } });
    urlHl = h('div', { class: 'url-hl mono', 'aria-hidden': 'true' });
    const sendBtn = isStream() ? topButton() : sending
      ? h('button', { class: 'btn', onclick: () => vscode.postMessage({ type: 'cancel' }) }, 'Cancel')
      : h('button', { class: 'btn', title: 'Send (Ctrl+Enter)', onclick: send }, 'Send');
    // Row 1: Protocol | Method | URL (takes all free width) | Send.
    const top = h('div', { class: 'urlbar' }, protoSel, methodSel || grpcSel, h('div', { class: 'urlwrap' }, urlHl, urlInput), sendBtn);

    // Row 2: environment left, secondary actions, overflow menu, file path right.
    // Actions marked `opt` collapse into the overflow menu at narrow widths
    // (container queries in editor.css); the menu always lists every action.
    const envBtn = h('button', { class: 'btn2 env', title: 'Environment: ' + (envName || 'none') + ' (click to switch)', onclick: () => vscode.postMessage({ type: 'switchEnv' }) },
      h('span', { class: 'muted' }, 'env '), h('span', { class: 'env-name' }, envName || 'none'));
    const actions = secondaryActions();
    const menu = h('div', { class: 'more-menu', role: 'menu', hidden: true },
      actions.map((a) => h('button', { class: 'more-item', role: 'menuitem', title: a.title, onclick: () => { menu.hidden = true; a.run(); } }, a.label)));
    const moreBtn = h('button', { class: 'btn2 more', title: 'More actions', 'aria-label': 'More actions', 'aria-haspopup': 'menu',
      onclick: (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; } }, '⋯');
    const bar2 = h('div', { class: 'actionbar' }, envBtn,
      actions.filter((a) => !a.menuOnly).map((a) => h('button', { class: 'btn2 act' + (a.opt ? ' opt opt-' + a.opt : ''), 'data-act': a.id, title: a.title, onclick: a.run }, a.label)),
      h('span', { class: 'more-wrap' }, moreBtn, menu),
      h('a', { href: '#', class: 'filelink mono', title: file + ' (open the request file)', onclick: (e) => { e.preventDefault(); vscode.postMessage({ type: 'openFile' }); } }, file));
    const sub = h('div', { class: 'subline' },
      h('span', { id: 'varline', class: 'err', hidden: !varLine }),
      req.settings && req.settings.verifySsl === false
        ? h('a', { href: '#', class: 'warn tls-off', title: 'Per-request setting (Settings tab)', onclick: (e) => { e.preventDefault(); ui.activeTab = 'settings'; persist(); renderRequest(); } }, '⚠ TLS verification OFF')
        : null);

    let pane;
    const tabIds = reqTabs().map((t) => t[0]);
    if (!tabIds.includes(ui.activeTab)) ui.activeTab = isDuplex() ? 'message' : isGrpc() ? 'grpc' : 'params';
    if (ui.activeTab === 'message') pane = isGrpc() ? grpcMessageEditor() : messageEditor();
    else if (ui.activeTab === 'grpc') pane = grpcEditor();
    else if (ui.activeTab === 'params') pane = paramsPane();
    else if (ui.activeTab === 'headers') pane = headersPane();
    else if (ui.activeTab === 'body') pane = bodyEditor();
    else if (ui.activeTab === 'auth') pane = authEditor();
    else if (ui.activeTab === 'tests') pane = testsEditor();
    else if (ui.activeTab === 'scripts') pane = scriptsEditor();
    else if (ui.activeTab === 'prerun') pane = preRunEditor();
    else if (ui.activeTab === 'docs') pane = docsEditor();
    else pane = isStream() ? streamSettingsEditor() : settingsEditor();

    sec.replaceChildren(top, bar2, sub,
      h('div', { id: 'err', class: 'error-box', hidden: true }),
      subtabs(reqTabs(), ui.activeTab, (t) => { ui.activeTab = t; persist(); renderRequest(); }),
      h('div', { class: 'pane' }, pane));
    paintUrl(); paintMeta();
    if (isGrpc()) grpcAutoLoad(); // debounced; only when the target changed (e.g. just switched to gRPC)
  }

  // ---------- response section ----------
  function highlightJson(text) {
    const pre = h('pre', { class: 'code-view' });
    const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) pre.append(document.createTextNode(text.slice(last, m.index)));
      if (m[1]) {
        pre.append(h('span', { class: m[2] ? 'j-key' : 'j-str' }, m[1]));
        if (m[2]) pre.append(document.createTextNode(m[2]));
      } else if (m[3]) pre.append(h('span', { class: 'j-lit' }, m[3]));
      else if (m[4]) pre.append(h('span', { class: 'j-num' }, m[4]));
      last = re.lastIndex;
    }
    if (last < text.length) pre.append(document.createTextNode(text.slice(last)));
    return pre;
  }

  function fmtSize(n) {
    return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
  }
  function statusClass(r) {
    return r.error || r.status === 0 ? 'err' : r.status < 300 ? 'ok' : r.status < 400 ? 'redir' : 'err';
  }

  // Response body viewer (read-only Monaco: fold arrows, Find, wrap). Folds and
  // scroll survive Pretty/Raw toggles and tab switches for the same response.
  let respViewer = null;
  let respViewerKey = '';
  let respStates = new Map();
  let respStatesFor = null;
  const RESP_VIEWER_MAX = 2000000;
  function dropRespViewer() {
    if (!respViewer) return;
    try { respStates.set(respViewerKey, respViewer.viewState()); } catch (e) { /* disposed */ }
    respViewer.destroy();
    respViewer = null;
  }
  function respLang(r, isJson) {
    if (isJson) return 'json';
    if (/xml/i.test(r.contentType || '')) return 'xml';
    if (/html/i.test(r.contentType || '')) return 'html';
    return 'text';
  }
  function responseText(r) {
    if (ui.respMode === 'raw') return { text: r.body, isJson: false };
    let text = r.body;
    let isJson = false;
    if (/json/i.test(r.contentType) || /^\s*[[{]/.test(text)) {
      try { text = JSON.stringify(JSON.parse(text), null, 2); isJson = true; } catch (e) { /* not json */ }
    }
    return { text, isJson };
  }
  function responseBody(r) {
    if (r.error) return h('div', { class: 'error-box' }, r.error);
    if (r.binary) return h('p', { class: 'muted pad' }, `Binary response (${r.contentType || 'unknown type'}) - not displayed.`);
    const box = h('div', { class: 'resp-body' + (ui.respWrap ? '' : ' nowrap') });
    if (r.truncated) box.append(h('p', { class: 'muted' }, 'Response truncated to 5 MB for display.'));
    const { text, isJson } = responseText(r);
    if (CM && CM.createViewer && text.length <= RESP_VIEWER_MAX) {
      const host = h('div', { class: 'cm-host resp-viewer' });
      box.append(host);
      const lang = ui.respMode === 'raw' ? 'text' : respLang(r, isJson);
      respViewerKey = ui.respMode;
      try {
        respViewer = CM.createViewer(host, { text, lang, label: 'Response body (read-only)', wrap: ui.respWrap, viewState: respStates.get(respViewerKey) });
        return box;
      } catch (e) { host.remove(); respViewer = null; }
    }
    box.append(isJson && text.length < RESP_VIEWER_MAX ? highlightJson(text) : h('pre', { class: 'code-view' }, text));
    return box;
  }
  function saveResponseBody(r) {
    vscode.postMessage({ type: 'saveResponse', text: responseText(r).text, contentType: r.contentType || '' });
  }
  function headersText(r) { return r.headers.map(([k, v]) => `${k}: ${v}`).join('\n'); }

  function testsPassedCount(t) { return (t.statusPassed ? 1 : 0) + t.checks.filter((c) => c.passed).length; }
  function testsView(r, t) {
    const row = (passed, label, expected, received) => h('tr', { class: passed ? 'pass' : 'fail' },
      h('td', { class: 'mk' }, h('span', { class: passed ? 'ok' : 'err', title: passed ? 'passed' : 'failed' }, passed ? '\u2713' : '\u2717')),
      h('td', { class: 'mono' }, label), h('td', { class: 'mono' }, expected), h('td', { class: 'mono ' + (passed ? '' : 'err') }, received));
    const statusReceived = r.error ? 'no response' : String(r.status);
    return h('table', { class: 'grid tests' },
      h('thead', null, h('tr', null, h('th', { class: 'mk' }), h('th', null, 'Check'), h('th', null, 'Expected'), h('th', null, 'Received'))),
      h('tbody', null, row(t.statusPassed, 'status', t.expectedStatus, statusReceived), t.checks.map((c) => row(c.passed, c.label, c.expected, c.received))));
  }

  function historyStrip() {
    if (!historyItems.length) return null;
    return h('div', { class: 'hist', role: 'list', 'aria-label': 'History (memory only)' },
      h('span', { class: 'muted' }, 'History'),
      historyItems.map((it) => h('button', {
        class: 'chip' + (it.i === selectedHist ? ' on' : ''), role: 'listitem',
        title: `${it.method} at ${it.at} - ${it.timeMs} ms`,
        onclick: () => vscode.postMessage({ type: 'history', index: it.i }),
      }, h('span', { class: 'st-' + (it.error || !it.status ? 'err' : it.status < 300 ? 'ok' : it.status < 400 ? 'redir' : 'err') }, it.status ? String(it.status) : 'ERR'), ' ', it.at)));
  }

  function renderResponse() {
    const sec = document.getElementById('resp');
    dropRespViewer();
    if (isStream() || gqlSubShown()) { renderTimeline(); return; }
    if (sending) { sec.replaceChildren(h('p', { class: 'muted pad' }, 'Sending...')); return; }
    if (!lastEntry) {
      sec.replaceChildren(h('p', { class: 'muted pad' }, 'Send the request to see the response. Shortcut: Ctrl+Enter (or Ctrl+Alt+Enter).'));
      return;
    }
    const r = lastEntry.response;
    dropRespViewer();
    if (respStatesFor !== lastEntry) { respStates = new Map(); respStatesFor = lastEntry; }
    const bar = h('div', { class: 'statusbar' },
      h('span', { class: 'status st-' + statusClass(r) }, r.status ? `${r.status} ${r.statusText}` : 'Error'),
      h('span', { class: 'muted' }, `${r.timeMs} ms`),
      h('span', { class: 'muted' }, fmtSize(r.sizeBytes || 0)),
      h('span', { class: 'muted' }, 'env ', lastEntry.env || 'none'),
      lastEntry.tests ? h('span', { class: lastEntry.tests.passed ? 'ok' : 'err', title: 'Expected status and assertions' },
        lastEntry.tests.passed ? 'Tests passed' : 'Tests failed', ` ${testsPassedCount(lastEntry.tests)}/${lastEntry.tests.checks.length + 1}`) : null,
      missingVars.length ? h('span', { class: 'warn' }, 'sent with unresolved: ' + missingVars.join(', ')) : null,
      lastEntry.tlsWarning ? h('span', { class: 'warn tls-off', title: lastEntry.tlsWarning }, '\u26a0 TLS verification was OFF') : null,
      lastEntry.preRun ? h('span', { class: 'muted prerun-note', title: lastEntry.preRun }, lastEntry.preRun) : null,
      h('span', { class: 'grow' }),
      !r.error && !r.binary ? h('button', { class: 'ib', title: 'Copy the response body as shown (Pretty or Raw)', onclick: () => vscode.postMessage({ type: 'copy', text: responseText(r).text }) }, 'Copy') : null,
      !r.error && !r.binary ? h('button', { class: 'ib', title: 'Save the response body to a file', onclick: () => saveResponseBody(r) }, 'Save...') : null);
    const tests = lastEntry.tests;
    const respTabs = [['body', 'Body', ''], ['headers', 'Headers', r.headers.length || '']];
    if (tests) respTabs.push(['tests', 'Tests', `${testsPassedCount(tests)}/${tests.checks.length + 1}`]);
    const logs = Array.isArray(lastEntry.scriptLogs) ? lastEntry.scriptLogs : [];
    const showLogs = logs.length > 0 || !!lastEntry.scriptsRan;
    if (showLogs) respTabs.push(['logs', 'Script logs', logs.length || '']);
    const tab = (ui.respTab === 'tests' && !tests) || (ui.respTab === 'logs' && !showLogs) ? 'body' : ui.respTab;
    const tabsEl = subtabs(respTabs, tab, (t) => { ui.respTab = t; persist(); renderResponse(); });
    if (tab === 'body' && !r.error && !r.binary) {
      const viewerTools = !!(CM && CM.createViewer);
      const vb = (label, title, fn) => h('button', { class: 'ib resp-tool', title, onclick: () => { if (respViewer) fn(respViewer); } }, label);
      tabsEl.append(h('span', { class: 'grow' }),
        viewerTools && ui.respMode === 'pretty' ? vb('Fold all', 'Collapse every block (Ctrl+K Ctrl+0). Use the arrows in the gutter for one block (Ctrl+Shift+[ / ]).', (v) => v.foldAll()) : null,
        viewerTools && ui.respMode === 'pretty' ? vb('Unfold all', 'Expand every block (Ctrl+K Ctrl+J)', (v) => v.unfoldAll()) : null,
        viewerTools ? vb('Find', 'Find in the response (Ctrl+F in the body)', (v) => v.find()) : null,
        h('button', { class: 'ib resp-tool' + (ui.respWrap ? ' on' : ''), 'aria-pressed': String(ui.respWrap), title: 'Wrap long lines', onclick: (e) => {
          ui.respWrap = !ui.respWrap; persist();
          if (respViewer) { respViewer.setWrap(ui.respWrap); e.currentTarget.classList.toggle('on', ui.respWrap); e.currentTarget.setAttribute('aria-pressed', String(ui.respWrap)); } else renderResponse();
        } }, 'Wrap'),
        seg([['pretty', 'Pretty'], ['raw', 'Raw']], ui.respMode, (m) => { ui.respMode = m; persist(); renderResponse(); }, 'Body view'));
    }
    let content;
    if (tab === 'tests') content = testsView(r, tests);
    else if (tab === 'logs') content = h('div', null, h('p', { class: 'muted small' }, 'console.log output from the pre-request [pre] and post-request [post] scripts. pw.test results are under Tests.'),
      logs.length ? h('pre', { class: 'script-logs mono' }, logs.map(String).join('\n')) : h('p', { class: 'muted' }, 'The scripts logged nothing.'));
    else if (tab === 'headers') {
      content = h('div', null,
        r.headers.length ? h('div', { class: 'row resp-hdr-tools' }, h('span', { class: 'grow' }), h('button', { class: 'ib', title: 'Copy all response headers as Name: value lines', onclick: () => vscode.postMessage({ type: 'copy', text: headersText(r) }) }, 'Copy headers')) : null,
        h('table', { class: 'grid' }, h('tbody', null, r.headers.map(([k, v]) => h('tr', null, h('td', { class: 'hk mono' }, k), h('td', { class: 'mono' }, v))))));
    } else content = responseBody(r);
    sec.replaceChildren(historyStrip() || '', bar, tabsEl, h('div', { class: 'resp-pane' }, content));
  }

  function render() { renderRequest(); renderResponse(); }
  // Re-render the request pane after a connection state change without losing the caret in the message editor.
  function renderRequestKeepFocus() {
    if (ui.activeTab === 'message' && document.activeElement && document.activeElement.closest && document.activeElement.closest('.cm-host')) {
      const open = streamState === 'open';
      document.querySelectorAll('.req .pane .row .btn, .req .pane .row .btn2').forEach((b) => { if (/^(Send message|Ping|Emit)$/.test(b.textContent)) b.disabled = !open; });
      const label = document.getElementById('conn-label');
      if (label) label.textContent = open ? 'Connected' : 'Not connected';
      const top = document.querySelector('.urlbar .btn');
      if (top) top.replaceWith(topButton());
      return;
    }
    renderRequest();
  }

  // ---------- layout: split + splitter ----------
  function buildLayout() {
    const layout = h('div', { class: 'layout', id: 'layout' },
      h('section', { class: 'req', id: 'req' }),
      h('div', { class: 'splitter', id: 'splitter', role: 'separator', tabindex: '0', 'aria-label': 'Resize request and response' }),
      h('section', { class: 'resp', id: 'resp', 'aria-live': 'polite' }));
    document.getElementById('app').replaceChildren(layout);
    const setSplit = (r) => {
      ui.split = Math.min(0.85, Math.max(0.15, r));
      layout.style.setProperty('--split', (ui.split * 100).toFixed(2) + '%');
    };
    setSplit(ui.split);
    const splitter = document.getElementById('splitter');
    splitter.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      splitter.setPointerCapture(e.pointerId);
      layout.classList.add('dragging');
      const move = (ev) => {
        const rect = layout.getBoundingClientRect();
        setSplit(layout.classList.contains('side') ? (ev.clientX - rect.left) / rect.width : (ev.clientY - rect.top) / rect.height);
      };
      const up = () => {
        splitter.removeEventListener('pointermove', move);
        splitter.removeEventListener('pointerup', up);
        layout.classList.remove('dragging');
        persist();
      };
      splitter.addEventListener('pointermove', move);
      splitter.addEventListener('pointerup', up);
    });
    splitter.addEventListener('keydown', (e) => {
      const side = layout.classList.contains('side');
      const d = (side ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 })[e.key];
      if (d) { e.preventDefault(); setSplit(ui.split + d * 0.05); persist(); }
    });
    // Response always on the right (Thunder Client style), at any width.
    const applyWide = () => layout.classList.add('side');
    new ResizeObserver(applyWide).observe(layout);
    applyWide();
  }

  const closeMenus = () => { for (const m of document.querySelectorAll('.more-menu')) m.hidden = true; };
  window.addEventListener('click', closeMenus);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenus();
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); send(); }
  });

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'clipboardText': {
        const done = clipWaits.get(m.id);
        if (done) { clipWaits.delete(m.id); done(typeof m.text === 'string' ? m.text : ''); }
        break;
      }
      case 'grpcMethods': {
        if (typeof m.seq === 'number' && m.seq !== grpcSeq) break; // superseded by a newer Refresh
        grpcLoading = false;
        grpcList = m.needsConfirm ? { needsConfirm: true, methods: [] }
          : m.error ? { error: String(m.error) } : { methods: Array.isArray(m.methods) ? m.methods : [], source: m.source, warnings: Array.isArray(m.warnings) ? m.warnings : [] };
        if (isGrpc()) grpcRepaint();
        break;
      }
      case 'load': {
        const focusedId = document.activeElement && document.activeElement.id;
        const fileChanged = file !== m.file;
        if (!req || req.url !== m.request.url || fileChanged) Object.assign(gql, { asked: false, schema: null, status: '', state: 'none', nav: null, search: '' });
        if (Array.isArray(m.preRunTargets)) preRunTargets = m.preRunTargets.map(String);
        inherited = m.inherited && typeof m.inherited === 'object' ? { headers: Array.isArray(m.inherited.headers) ? m.inherited.headers : [], auth: m.inherited.auth, error: m.inherited.error } : { headers: [] };
        if (ui.file !== m.file) { ui.file = m.file; persist(); }
        req = m.request; file = m.file; drafts = null; prDrafts = null; capDrafts = null; autoRows = null;
        if (fileChanged) { grpcList = null; grpcLoading = false; grpcAutoKey = ''; }
        if (isDuplex() && !saved.activeTab) ui.activeTab = 'message';
        renderRequest(); renderResponse();
        if (focusedId) { const el = document.getElementById(focusedId); if (el) el.focus(); }
        scheduleVars(true);
        if (isGrpc()) grpcAutoLoad();
        break;
      }
      case 'env': envName = m.active; renderRequest(); renderResponse(); break;
      case 'autoHeaders':
        autoRows = Array.isArray(m.rows) ? m.rows : [];
        paintAutoHeaders();
        break;
      case 'vars':
        varInfo = new Map((Array.isArray(m.info) ? m.info : []).map((v) => [v.name, v]));
        varLine = typeof m.line === 'string' ? m.line : '';
        paintUrl(); paintMeta();
        if (ui.activeTab === 'params' && pathBox && !pathBox.contains(document.activeElement)) paintPathParams();
        break;
      case 'sending': sending = true; missingVars = m.missing || []; renderRequest(); renderResponse(); break;
      case 'response':
        sending = false; lastEntry = m.entry;
        if (m.history) historyItems = m.history;
        selectedHist = typeof m.selected === 'number' ? m.selected : 0;
        missingVars = m.missing || [];
        renderRequest(); renderResponse(); break;
      case 'error':
        // A late "Not connected" (sent while connecting) is wrong once the stream is open.
        if (streamState === 'open' && /^Not connected/.test(String(m.message || ''))) break;
        sending = false; renderRequest(); renderResponse(); showError(m.message); break;
      case 'triggerSend': send(); break;
      case 'stream':
        if (m.event && typeof m.event === 'object') {
          appendTimeline(m.event);
          clearStaleNotConnected(false);
          if (m.event.kind === 'sent') clearSendError(); // a message went out: an earlier refusal is stale
          if (isStream() || gqlSubShown()) paintCounts();
        }
        break;
      case 'timeline':
        timeline = Array.isArray(m.events) ? m.events.slice(-MAX_TL) : [];
        if (isStream()) renderTimeline();
        break;
      case 'streamState':
        streamState = m.state || 'closed'; streamConnecting = !!m.connecting; streamInfo = m.info || {};
        // A "Not connected" error from an earlier send/ping is stale once the connection is open.
        if (isStream()) { renderRequestKeepFocus(); renderTimeline(); }
        else if (gqlSubShown()) { renderRequestKeepFocus(); renderTimeline(); }
        // After the re-render, so a rebuilt banner is checked too.
        clearStaleNotConnected(false);
        break;
      case 'proxyInfo': {
        proxyLine = String(m.line || '');
        const el = document.getElementById('proxy-line');
        if (el) el.textContent = proxyLine;
        break;
      }
      case 'graphqlSchemaAutoSkipped':
        gql.state = gql.schema ? 'ok' : 'none';
        if (m.reason) gql.status = String(m.reason); else if (!gql.schema) gql.status = '';
        if (req && req.body.type === 'graphql') renderRequestKeepFocus();
        break;
      case 'graphqlSchema': {
        if (m.ok) gqlSetSchema(m.data, { fetchedAt: m.fetchedAt });
        if (m.ok && typeof m.schemaFile === 'string' && req && req.body.type === 'graphql' && req.body.schemaFile !== m.schemaFile) { req.body.schemaFile = m.schemaFile; scheduleSave(); }
        else if (m.error) { gql.state = 'error'; gql.status = m.error; }
        else { gql.state = gql.schema ? 'ok' : 'none'; }
        if (req && req.body.type === 'graphql') renderRequestKeepFocus();
        break;
      }
      case 'pickedFile': {
        if (!req || typeof m.path !== 'string') break;
        if (m.target === 'binary' && req.body.type === 'binary') req.body.file = m.path;
        else if (typeof m.target === 'string' && m.target.startsWith('cert:') && CERT_KEYS.includes(m.target.slice(5))) setCert(m.target.slice(5), m.path);
        else if (typeof m.target === 'number' && req.body.form && req.body.form[m.target] && req.body.form[m.target].type === 'file') req.body.form[m.target].value = m.path;
        else break;
        scheduleSave(); renderRequest();
        break;
      }
    }
  });

  buildLayout();
  render();
  vscode.postMessage({ type: 'ready' });
})();
