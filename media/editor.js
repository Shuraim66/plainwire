// Request editor webview. Plain JS, no dependencies, no network access.
// All user data is rendered with textContent (never innerHTML).
(function () {
  const vscode = acquireVsCodeApi();
  const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
  const BODY_TYPES = [
    ['none', 'None'], ['json', 'JSON'], ['text', 'Text'], ['xml', 'XML'],
    ['form-urlencoded', 'Form URL-encoded'], ['form-data', 'Multipart form'], ['graphql', 'GraphQL'],
  ];
  let req = null;
  let file = '';
  let activeTab = 'params';
  let respTab = 'body';
  let lastEntry = null;
  let saveTimer = null;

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

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => vscode.postMessage({ type: 'save', request: req }), 400);
  }

  function send() {
    clearTimeout(saveTimer);
    vscode.postMessage({ type: 'send', request: req });
  }

  // ---------- Request side ----------
  function kvTable(list, onChange, placeholder) {
    const wrap = h('div', { class: 'kv' });
    const rows = list.map((kv, i) =>
      h('div', { class: 'kv-row' },
        h('input', { type: 'checkbox', title: 'Enabled', checked: kv.enabled !== false, onchange: (e) => { if (e.target.checked) delete kv.enabled; else kv.enabled = false; onChange(); } }),
        h('input', { class: 'kv-name', placeholder: placeholder[0], value: kv.name, oninput: (e) => { kv.name = e.target.value; onChange(); } }),
        h('input', { class: 'kv-value', placeholder: placeholder[1], value: kv.value, oninput: (e) => { kv.value = e.target.value; onChange(); } }),
        h('button', { class: 'icon', title: 'Remove', onclick: () => { list.splice(i, 1); onChange(); render(); } }, '\u00d7'),
      ));
    wrap.append(...rows);
    wrap.append(h('button', { class: 'link', onclick: () => { list.push({ name: '', value: '' }); onChange(); render(); focusLast(); } }, '+ Add'));
    return wrap;
  }

  function focusLast() {
    const inputs = document.querySelectorAll('.kv-name');
    if (inputs.length) inputs[inputs.length - 1].focus();
  }

  function tabs(names, current, onPick) {
    return h('div', { class: 'tabs', role: 'tablist' }, names.map(([id, label]) =>
      h('button', { role: 'tab', class: id === current ? 'tab active' : 'tab', 'aria-selected': id === current ? 'true' : 'false', onclick: () => onPick(id) }, label)));
  }

  function countEnabled(list) {
    return list.filter((x) => x.enabled !== false && x.name).length;
  }

  function bodyEditor() {
    const b = req.body;
    const sel = h('select', { onchange: (e) => { b.type = e.target.value; if ((b.type === 'form-urlencoded' || b.type === 'form-data') && !b.form) b.form = []; scheduleSave(); render(); } },
      BODY_TYPES.map(([v, l]) => h('option', { value: v, selected: v === b.type ? true : undefined }, l)));
    sel.value = b.type;
    const out = h('div', { class: 'body-editor' }, h('div', { class: 'row' }, h('label', null, 'Type '), sel));
    if (b.type === 'json' || b.type === 'text' || b.type === 'xml') {
      const ta = h('textarea', { class: 'code', spellcheck: 'false', value: b.content || '', oninput: (e) => { b.content = e.target.value; scheduleSave(); } });
      out.append(ta);
      if (b.type === 'json') {
        out.append(h('button', { class: 'link', onclick: () => { try { b.content = JSON.stringify(JSON.parse(b.content || ''), null, 2); scheduleSave(); render(); } catch (err) { showError('Body is not valid JSON (variables like {{x}} must be inside quotes to format).'); } } }, 'Format JSON'));
      }
    } else if (b.type === 'form-urlencoded' || b.type === 'form-data') {
      b.form = b.form || [];
      out.append(kvTable(b.form, scheduleSave, ['field', 'value']));
    } else if (b.type === 'graphql') {
      out.append(h('div', { class: 'label' }, 'Query'));
      out.append(h('textarea', { class: 'code', spellcheck: 'false', value: b.content || '', oninput: (e) => { b.content = e.target.value; scheduleSave(); } }));
      out.append(h('div', { class: 'label' }, 'Variables (JSON)'));
      out.append(h('textarea', { class: 'code small', spellcheck: 'false', value: b.variables || '', oninput: (e) => { b.variables = e.target.value; scheduleSave(); } }));
    } else {
      out.append(h('p', { class: 'muted' }, 'This request has no body.'));
    }
    return out;
  }

  function authEditor() {
    const a = req.auth;
    const sel = h('select', { onchange: (e) => {
      const t = e.target.value;
      if (t === 'basic') req.auth = { type: 'basic', username: '', password: '' };
      else if (t === 'bearer') req.auth = { type: 'bearer', token: '' };
      else req.auth = { type: 'none' };
      scheduleSave(); render();
    } }, [['none', 'No auth'], ['basic', 'Basic'], ['bearer', 'Bearer token']].map(([v, l]) => h('option', { value: v }, l)));
    sel.value = a.type;
    const out = h('div', { class: 'auth-editor' }, h('div', { class: 'row' }, h('label', null, 'Type '), sel));
    const field = (label, key, type) => h('div', { class: 'row' }, h('label', { class: 'w' }, label),
      h('input', { type: type || 'text', class: 'grow', value: a[key] || '', placeholder: key === 'token' || key === 'password' ? 'use {{VAR}} from .env for secrets' : '', oninput: (e) => { a[key] = e.target.value; scheduleSave(); } }));
    if (a.type === 'basic') out.append(field('Username', 'username'), field('Password', 'password', 'password'));
    if (a.type === 'bearer') {
      out.append(field('Token', 'token', 'password'));
      out.append(h('div', { class: 'row' }, h('label', { class: 'w' }, 'Prefix'),
        h('input', { class: 'grow', value: a.prefix === undefined ? 'Bearer' : a.prefix, oninput: (e) => { if (e.target.value === 'Bearer') delete a.prefix; else a.prefix = e.target.value; scheduleSave(); } })));
    }
    if (a.type !== 'none') out.append(h('p', { class: 'muted' }, 'Tip: keep secrets out of git. Put them in .env (e.g. API_TOKEN=...) and reference them as {{API_TOKEN}}.'));
    return out;
  }

  function settingsEditor() {
    return h('div', { class: 'settings' },
      h('div', { class: 'row' }, h('label', { class: 'w' }, 'Name'), h('input', { class: 'grow', value: req.name, oninput: (e) => { req.name = e.target.value; scheduleSave(); } })),
      h('div', { class: 'row' }, h('label', { class: 'w' }, 'Expected status'),
        h('input', { type: 'number', min: '100', max: '599', placeholder: 'any 2xx', value: req.expect && req.expect.status ? String(req.expect.status) : '', oninput: (e) => {
          const v = parseInt(e.target.value, 10);
          if (v >= 100 && v <= 599) req.expect = { status: v }; else delete req.expect;
          scheduleSave();
        } }), h('span', { class: 'muted' }, ' used by the collection runner')),
      h('div', { class: 'label' }, 'Notes'),
      h('textarea', { class: 'small', value: req.docs || '', oninput: (e) => { if (e.target.value) req.docs = e.target.value; else delete req.docs; scheduleSave(); } }),
      h('p', { class: 'muted' }, 'Stored in ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); vscode.postMessage({ type: 'openFile' }); } }, file), ' - plain JSON, safe to commit.'));
  }

  // ---------- Response side ----------
  function fmtSize(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  // Tiny JSON highlighter producing DOM nodes (no innerHTML).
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

  function responseBody(r) {
    if (r.error) return h('div', { class: 'error-box' }, r.error);
    if (r.binary) return h('p', { class: 'muted' }, `Binary response (${r.contentType || 'unknown type'}, ${fmtSize(r.sizeBytes)}) - not displayed.`);
    let text = r.body;
    let isJson = false;
    if (/json/i.test(r.contentType) || /^\s*[[{]/.test(text)) {
      try { text = JSON.stringify(JSON.parse(text), null, 2); isJson = true; } catch (e) { /* not json */ }
    }
    const box = h('div', null);
    if (r.truncated) box.append(h('p', { class: 'muted' }, 'Response truncated to 5 MB for display.'));
    box.append(isJson && text.length < 2000000 ? highlightJson(text) : h('pre', { class: 'code-view' }, text));
    return box;
  }

  function responseView() {
    const wrap = h('section', { class: 'response', 'aria-live': 'polite' });
    if (!lastEntry) {
      wrap.append(h('p', { class: 'muted' }, 'Send the request to see the response. Shortcut: Ctrl+Enter (or Ctrl+Alt+Enter).'));
      return wrap;
    }
    const r = lastEntry.response;
    const cls = r.status === 0 ? 'err' : r.status < 300 ? 'ok' : r.status < 400 ? 'redir' : 'err';
    wrap.append(h('div', { class: 'resp-meta' },
      h('span', { class: 'status ' + cls }, r.status ? `${r.status} ${r.statusText}` : 'Error'),
      h('span', null, `${r.timeMs} ms`),
      h('span', null, fmtSize(r.sizeBytes)),
      h('button', { class: 'link', onclick: () => vscode.postMessage({ type: 'copy', text: r.body }) }, 'Copy body')));
    wrap.append(tabs([['body', 'Body'], ['headers', `Headers (${r.headers.length})`]], respTab, (t) => { respTab = t; render(); }));
    if (respTab === 'headers') {
      const tbl = h('table', { class: 'headers' });
      for (const [k, v] of r.headers) tbl.append(h('tr', null, h('td', { class: 'hk' }, k), h('td', null, v)));
      wrap.append(tbl);
    } else {
      wrap.append(responseBody(r));
    }
    return wrap;
  }

  let historyItems = [];
  let missingVars = [];
  let envName = null;
  let sending = false;

  function showError(msg) {
    const el = document.getElementById('err');
    if (el) { el.textContent = msg; el.hidden = !msg; }
  }

  function render() {
    const app = document.getElementById('app');
    if (!req) { app.replaceChildren(h('p', { class: 'muted' }, 'Loading...')); return; }
    const methodSel = h('select', { class: 'method m-' + req.method, 'aria-label': 'Method', onchange: (e) => { req.method = e.target.value; scheduleSave(); render(); } },
      METHODS.map((m) => h('option', { value: m }, m)));
    methodSel.value = req.method;
    const url = h('input', { id: 'url', class: 'url', 'aria-label': 'URL', placeholder: 'https://api.example.com/items or {{baseUrl}}/items', value: req.url, spellcheck: 'false',
      oninput: (e) => { req.url = e.target.value; scheduleSave(); },
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } } });
    const sendBtn = sending
      ? h('button', { class: 'primary', onclick: () => vscode.postMessage({ type: 'cancel' }) }, 'Cancel')
      : h('button', { class: 'primary', onclick: send }, 'Send');

    const top = h('div', { class: 'topbar' }, methodSel, url, sendBtn);
    const envBar = h('div', { class: 'envbar' },
      h('span', { class: 'muted' }, 'Environment: '),
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); vscode.postMessage({ type: 'switchEnv' }); } }, envName || 'none'),
      missingVars.length ? h('span', { class: 'warn' }, `  Unresolved: ${missingVars.map((v) => '{{' + v + '}}').join(', ')}`) : null);

    const tabBar = tabs([
      ['params', `Params${countEnabled(req.params) ? ' (' + countEnabled(req.params) + ')' : ''}`],
      ['headers', `Headers${countEnabled(req.headers) ? ' (' + countEnabled(req.headers) + ')' : ''}`],
      ['body', `Body${req.body.type !== 'none' ? ' *' : ''}`],
      ['auth', `Auth${req.auth.type !== 'none' ? ' *' : ''}`],
      ['settings', 'Settings'],
    ], activeTab, (t) => { activeTab = t; render(); });

    let pane;
    if (activeTab === 'params') pane = kvTable(req.params, scheduleSave, ['name', 'value']);
    else if (activeTab === 'headers') pane = kvTable(req.headers, scheduleSave, ['Header', 'value']);
    else if (activeTab === 'body') pane = bodyEditor();
    else if (activeTab === 'auth') pane = authEditor();
    else pane = settingsEditor();

    const hist = historyItems.length > 1
      ? h('div', { class: 'history' }, h('label', null, 'History (memory only) '),
        h('select', { onchange: (e) => vscode.postMessage({ type: 'history', index: Number(e.target.value) }) },
          historyItems.map((it) => h('option', { value: String(it.i) }, it.label))))
      : null;

    app.replaceChildren(
      h('h1', { class: 'title' }, req.name),
      top, envBar,
      h('div', { id: 'err', class: 'error-box', hidden: true }),
      h('section', { class: 'request' }, tabBar, h('div', { class: 'pane' }, pane)),
      hist,
      sending ? h('p', { class: 'muted' }, 'Sending...') : responseView());
  }

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); send(); }
  });

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    switch (m.type) {
      case 'load': {
        const focusedId = document.activeElement && document.activeElement.id;
        req = m.request; file = m.file; render();
        if (focusedId) { const el = document.getElementById(focusedId); if (el) el.focus(); }
        break;
      }
      case 'env': envName = m.active; render(); break;
      case 'sending': sending = true; missingVars = m.missing || []; render(); break;
      case 'response':
        sending = false; lastEntry = m.entry; if (m.history) historyItems = m.history; missingVars = m.missing || missingVars; render(); break;
      case 'error': sending = false; render(); showError(m.message); break;
      case 'triggerSend': send(); break;
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
