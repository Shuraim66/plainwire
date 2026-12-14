// Request editor webview. Plain JS, no dependencies, no network access.
// All user data is rendered with textContent / createElement (never innerHTML).
(function () {
  const vscode = acquireVsCodeApi();
  const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
  const BODY_TYPES = [
    ['none', 'None'], ['json', 'JSON'], ['text', 'Text'], ['xml', 'XML'],
    ['form-urlencoded', 'Form'], ['form-data', 'Multipart'], ['graphql', 'GraphQL'],
  ];
  const AUTH_TYPES = [['none', 'None'], ['basic', 'Basic'], ['bearer', 'Bearer']];
  const WIDE_PX = 1100;
  // Mirror of src/model/varTokens.ts tokenize(); keep the regex in sync.
  const VAR_RE = /\{\{\s*([A-Za-z0-9_.$-]+)\s*\}\}/g;

  const saved = vscode.getState() || {};
  const ui = {
    split: typeof saved.split === 'number' ? saved.split : 0.5,
    activeTab: saved.activeTab || 'params',
    respTab: saved.respTab || 'body',
    respMode: saved.respMode || 'pretty',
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
  }
  function saveNow() {
    clearTimeout(saveTimer);
    vscode.postMessage({ type: 'save', request: req });
  }
  function send() {
    clearTimeout(saveTimer);
    vscode.postMessage({ type: 'send', request: req });
  }

  // ---------- variables ----------
  const enabled = (list) => (list || []).filter((kv) => kv.enabled !== false);
  function varTexts() {
    if (!req) return [];
    const t = [req.url];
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
    return t;
  }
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
    if (!v.resolved) return `${name}: not defined in ${envName || 'any environment (no active environment)'}`;
    if (v.secret) return `${name} = ${v.preview} (secret, masked)`;
    return `${name} = ${v.preview}`;
  }

  // ---------- URL bar with highlight overlay ----------
  let urlInput = null;
  let urlHl = null;
  function paintUrl() {
    if (!urlHl) return;
    const nodes = tokenize(req.url).map((tok) => {
      if (tok.kind === 'text') return document.createTextNode(tok.text);
      const v = varInfo.get(tok.name);
      const cls = !v ? 'var' : v.resolved ? 'var ok' : 'var bad';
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

  function paintMeta() {
    const el = document.getElementById('varline');
    if (el) { el.textContent = varLine; el.hidden = !varLine; }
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
    const formN = (b.type === 'form-urlencoded' || b.type === 'form-data') ? countEnabled(b.form) : 0;
    return [
      ['params', 'Params', countEnabled(req.params) || ''],
      ['headers', 'Headers', countEnabled(req.headers) || ''],
      ['body', 'Body', b.type === 'none' ? '' : formN || (BODY_TYPES.find((x) => x[0] === b.type) || [, ''])[1]],
      ['auth', 'Auth', req.auth.type === 'none' ? '' : req.auth.type],
      ['settings', 'Settings', ''],
    ];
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

  // ---------- panes ----------
  function codeArea(value, onInput, cls) {
    return h('textarea', { class: 't code ' + (cls || ''), spellcheck: 'false', value: value || '', oninput: (e) => { onInput(e.target.value); scheduleSave(); } });
  }

  function bodyEditor() {
    const b = req.body;
    const out = h('div', { class: 'pane-body' }, seg(BODY_TYPES, b.type, (t) => {
      b.type = t;
      if ((t === 'form-urlencoded' || t === 'form-data') && !b.form) b.form = [];
      scheduleSave(); renderRequest();
    }, 'Body type'));
    if (b.type === 'json' || b.type === 'text' || b.type === 'xml') {
      out.append(codeArea(b.content, (v) => { b.content = v; }));
      if (b.type === 'json') {
        out.append(h('div', { class: 'row' }, h('button', { class: 'btn2', onclick: () => {
          try { b.content = JSON.stringify(JSON.parse(b.content || ''), null, 2); scheduleSave(); renderRequest(); } catch (err) { showError('Body is not valid JSON (variables like {{x}} must be inside quotes to format).'); }
        } }, 'Format JSON')));
      }
    } else if (b.type === 'form-urlencoded' || b.type === 'form-data') {
      b.form = b.form || [];
      out.append(kvTable(b.form, ['field', 'value']));
    } else if (b.type === 'graphql') {
      out.append(h('div', { class: 'gql' },
        h('div', null, h('div', { class: 'label' }, 'Query'), codeArea(b.content, (v) => { b.content = v; })),
        h('div', null, h('div', { class: 'label' }, 'Variables (JSON)'), codeArea(b.variables, (v) => { b.variables = v; }))));
    } else {
      out.append(h('p', { class: 'muted' }, 'This request has no body.'));
    }
    return out;
  }

  function authEditor() {
    const a = req.auth;
    const out = h('div', { class: 'pane-body' }, seg(AUTH_TYPES, a.type, (t) => {
      if (t === 'basic') req.auth = { type: 'basic', username: '', password: '' };
      else if (t === 'bearer') req.auth = { type: 'bearer', token: '' };
      else req.auth = { type: 'none' };
      scheduleSave(); renderRequest();
    }, 'Auth type'));
    const field = (label, key, type) => h('label', { class: 'row' }, h('span', { class: 'w' }, label),
      h('input', { type: type || 'text', class: 't grow mono', spellcheck: 'false', value: a[key] || '', placeholder: key === 'token' || key === 'password' ? 'use {{VAR}} from .env for secrets' : '', oninput: (e) => { a[key] = e.target.value; scheduleSave(); } }));
    if (a.type === 'basic') out.append(field('Username', 'username'), field('Password', 'password', 'password'));
    if (a.type === 'bearer') {
      out.append(field('Token', 'token', 'password'));
      out.append(h('label', { class: 'row' }, h('span', { class: 'w' }, 'Prefix'),
        h('input', { class: 't grow mono', value: a.prefix === undefined ? 'Bearer' : a.prefix, oninput: (e) => { if (e.target.value === 'Bearer') delete a.prefix; else a.prefix = e.target.value; scheduleSave(); } })));
    }
    if (a.type !== 'none') out.append(h('p', { class: 'muted' }, 'Tip: keep secrets out of git. Put them in .env (e.g. API_TOKEN=...) and reference them as {{API_TOKEN}}.'));
    return out;
  }

  function settingsEditor() {
    return h('div', { class: 'pane-body' },
      h('label', { class: 'row' }, h('span', { class: 'w' }, 'Name'), h('input', { class: 't grow', value: req.name, oninput: (e) => { req.name = e.target.value; scheduleSave(); } })),
      h('label', { class: 'row' }, h('span', { class: 'w' }, 'Expected status'),
        h('input', { type: 'number', class: 't num', min: '100', max: '599', placeholder: 'any 2xx', value: req.expect && req.expect.status ? String(req.expect.status) : '', oninput: (e) => {
          const v = parseInt(e.target.value, 10);
          if (v >= 100 && v <= 599) req.expect = { status: v }; else delete req.expect;
          scheduleSave();
        } }), h('span', { class: 'muted' }, 'used by the collection runner')),
      h('div', { class: 'label' }, 'Notes'),
      h('textarea', { class: 't notes', value: req.docs || '', oninput: (e) => { if (e.target.value) req.docs = e.target.value; else delete req.docs; scheduleSave(); } }));
  }

  // ---------- request section ----------
  function showError(msg) {
    const el = document.getElementById('err');
    if (el) { el.textContent = msg; el.hidden = !msg; }
  }

  function renderRequest() {
    const sec = document.getElementById('req');
    if (!req) { sec.replaceChildren(h('p', { class: 'muted pad' }, 'Loading...')); return; }
    const methodSel = h('select', { class: 't method m ' + req.method, 'aria-label': 'Method', onchange: (e) => { req.method = e.target.value; scheduleSave(); methodSel.className = 't method m ' + req.method; } },
      METHODS.map((m) => h('option', { value: m, class: 'm ' + m }, m)));
    methodSel.value = req.method;
    urlInput = h('input', { id: 'url', class: 'url', 'aria-label': 'URL', placeholder: 'https://api.example.com/items or {{baseUrl}}/items', value: req.url, spellcheck: 'false', autocomplete: 'off',
      oninput: (e) => { req.url = e.target.value; paintUrl(); scheduleSave(); },
      onscroll: () => { urlHl.scrollLeft = urlInput.scrollLeft; },
      onkeyup: () => { urlHl.scrollLeft = urlInput.scrollLeft; },
      onmousemove: urlHover,
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } } });
    urlHl = h('div', { class: 'url-hl mono', 'aria-hidden': 'true' });
    const sendBtn = sending
      ? h('button', { class: 'btn', onclick: () => vscode.postMessage({ type: 'cancel' }) }, 'Cancel')
      : h('button', { class: 'btn', title: 'Send (Ctrl+Enter)', onclick: send }, 'Send');
    const envBtn = h('button', { class: 'btn2 env', title: 'Switch environment', onclick: () => vscode.postMessage({ type: 'switchEnv' }) },
      h('span', { class: 'muted' }, 'env '), envName || 'none');

    const top = h('div', { class: 'urlbar' }, methodSel, h('div', { class: 'urlwrap' }, urlHl, urlInput), envBtn, sendBtn,
      h('button', { class: 'btn2', title: 'Save now (saves automatically)', onclick: saveNow }, 'Save'));
    const sub = h('div', { class: 'subline' },
      h('a', { href: '#', class: 'filelink mono', title: 'Open the request file', onclick: (e) => { e.preventDefault(); vscode.postMessage({ type: 'openFile' }); } }, file),
      h('span', { id: 'varline', class: 'err', hidden: !varLine }, varLine));

    let pane;
    if (ui.activeTab === 'params') pane = kvTable(req.params, ['name', 'value']);
    else if (ui.activeTab === 'headers') pane = kvTable(req.headers, ['header', 'value']);
    else if (ui.activeTab === 'body') pane = bodyEditor();
    else if (ui.activeTab === 'auth') pane = authEditor();
    else pane = settingsEditor();

    sec.replaceChildren(top, sub,
      h('div', { id: 'err', class: 'error-box', hidden: true }),
      subtabs(reqTabs(), ui.activeTab, (t) => { ui.activeTab = t; persist(); renderRequest(); }),
      h('div', { class: 'pane' }, pane));
    paintUrl();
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

  function responseBody(r) {
    if (r.error) return h('div', { class: 'error-box' }, r.error);
    if (r.binary) return h('p', { class: 'muted pad' }, `Binary response (${r.contentType || 'unknown type'}) - not displayed.`);
    const box = h('div', { class: 'resp-body' });
    if (r.truncated) box.append(h('p', { class: 'muted' }, 'Response truncated to 5 MB for display.'));
    if (ui.respMode === 'raw') { box.append(h('pre', { class: 'code-view' }, r.body)); return box; }
    let text = r.body;
    let isJson = false;
    if (/json/i.test(r.contentType) || /^\s*[[{]/.test(text)) {
      try { text = JSON.stringify(JSON.parse(text), null, 2); isJson = true; } catch (e) { /* not json */ }
    }
    box.append(isJson && text.length < 2000000 ? highlightJson(text) : h('pre', { class: 'code-view' }, text));
    return box;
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
    if (sending) { sec.replaceChildren(h('p', { class: 'muted pad' }, 'Sending...')); return; }
    if (!lastEntry) {
      sec.replaceChildren(h('p', { class: 'muted pad' }, 'Send the request to see the response. Shortcut: Ctrl+Enter (or Ctrl+Alt+Enter).'));
      return;
    }
    const r = lastEntry.response;
    const bar = h('div', { class: 'statusbar' },
      h('span', { class: 'status st-' + statusClass(r) }, r.status ? `${r.status} ${r.statusText}` : 'Error'),
      h('span', { class: 'muted' }, `${r.timeMs} ms`),
      h('span', { class: 'muted' }, fmtSize(r.sizeBytes || 0)),
      h('span', { class: 'muted' }, 'env ', lastEntry.env || 'none'),
      missingVars.length ? h('span', { class: 'warn' }, 'sent with unresolved: ' + missingVars.join(', ')) : null,
      h('span', { class: 'grow' }),
      h('button', { class: 'ib', title: 'Copy response body', onclick: () => vscode.postMessage({ type: 'copy', text: r.body }) }, 'Copy'));
    const tabsEl = subtabs([['body', 'Body', ''], ['headers', 'Headers', r.headers.length || '']], ui.respTab, (t) => { ui.respTab = t; persist(); renderResponse(); });
    if (ui.respTab === 'body' && !r.error && !r.binary) {
      tabsEl.append(h('span', { class: 'grow' }), seg([['pretty', 'Pretty'], ['raw', 'Raw']], ui.respMode, (m) => { ui.respMode = m; persist(); renderResponse(); }, 'Body view'));
    }
    let content;
    if (ui.respTab === 'headers') {
      content = h('table', { class: 'grid' }, h('tbody', null, r.headers.map(([k, v]) => h('tr', null, h('td', { class: 'hk mono' }, k), h('td', { class: 'mono' }, v)))));
    } else content = responseBody(r);
    sec.replaceChildren(historyStrip() || '', bar, tabsEl, h('div', { class: 'resp-pane' }, content));
  }

  function render() { renderRequest(); renderResponse(); }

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
    const applyWide = () => layout.classList.toggle('side', layout.clientWidth > WIDE_PX);
    new ResizeObserver(applyWide).observe(layout);
    applyWide();
  }

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); send(); }
  });

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'load': {
        const focusedId = document.activeElement && document.activeElement.id;
        req = m.request; file = m.file; renderRequest();
        if (focusedId) { const el = document.getElementById(focusedId); if (el) el.focus(); }
        scheduleVars(true);
        break;
      }
      case 'env': envName = m.active; renderRequest(); renderResponse(); break;
      case 'vars':
        varInfo = new Map((Array.isArray(m.info) ? m.info : []).map((v) => [v.name, v]));
        varLine = typeof m.line === 'string' ? m.line : '';
        paintUrl(); paintMeta();
        break;
      case 'sending': sending = true; missingVars = m.missing || []; renderRequest(); renderResponse(); break;
      case 'response':
        sending = false; lastEntry = m.entry;
        if (m.history) historyItems = m.history;
        selectedHist = typeof m.selected === 'number' ? m.selected : 0;
        missingVars = m.missing || [];
        renderRequest(); renderResponse(); break;
      case 'error': sending = false; renderRequest(); renderResponse(); showError(m.message); break;
      case 'triggerSend': send(); break;
    }
  });

  buildLayout();
  render();
  vscode.postMessage({ type: 'ready' });
})();
