/**
 * Pure HTML builder for the Import report webview (no vscode import, so it is unit-testable).
 * Only names, counts and paths are rendered - never secret values.
 */
import * as path from 'node:path';
import type { WriteReport } from '../importers/writer';
import { slugify } from '../model/schema';
import { escapeHtml } from './util';

export interface ImportReportEntry {
  source: string;
  report: WriteReport;
}

export interface ImportReportInput {
  root: string;
  entries: ImportReportEntry[];
  /** Skip reasons from sources that produced nothing importable. */
  skippedSources: string[];
  /** Preview (dry run): nothing written yet; shows Import / Cancel buttons. */
  preview?: boolean;
  /** Shown above the report after a real import when it differs from the preview. */
  notice?: string;
}

export interface ImportReportAssets {
  cspSource: string;
  baseCss: string;
  importCss: string;
  /** Script nonce; required for the preview buttons. */
  nonce?: string;
}

const e = escapeHtml;

function rel(root: string, file: string): string {
  const r = path.relative(root, file);
  return (r && !r.startsWith('..') && !path.isAbsolute(r) ? r : file).split(path.sep).join('/');
}

function list(items: string[], none: string, cls = ''): string {
  if (!items.length) return `<p class="muted none">${e(none)}</p>`;
  return `<ul class="items${cls ? ' ' + cls : ''}">${items.map((s) => `<li>${e(s)}</li>`).join('')}</ul>`;
}

function names(keys: string[]): string {
  return keys.map((k) => `<code>${e(k)}</code>`).join(', ');
}

export function importReportHtml(input: ImportReportInput, assets: ImportReportAssets): string {
  const { root, entries } = input;
  const reports = entries.map((x) => x.report);
  const sum = (f: (r: WriteReport) => number) => reports.reduce((n, r) => n + f(r), 0);
  const requests = sum((r) => r.requests);
  const collections = sum((r) => r.collections.length);
  const folders = sum((r) => r.collections.reduce((n, c) => n + c.folders, 0));
  const environments = sum((r) => r.environments.length);
  const files = reports.flatMap((r) => r.files ?? []);
  const secretsMoved = sum((r) => r.secretsMoved);
  const warnings = entries.flatMap((x) => x.report.warnings.map((w) => ({ source: x.source, text: w })));
  const skipped = [
    ...entries.flatMap((x) => x.report.skipped.map((s) => ({ source: x.source, text: s }))),
    ...input.skippedSources.map((s) => ({ source: '', text: s })),
  ];
  const secrets = entries.flatMap((x) => (x.report.secrets ?? []).map((s) => ({ ...s, source: x.source })));
  const unreadable = entries.flatMap((x) => (x.report.unreadable ?? []).map((u) => ({ ...u, source: x.source })));
  const unreadableCount = unreadable.reduce((n, u) => n + u.keys.length, 0);

  const pv = !!input.preview;
  const w = (done: string, will: string) => (pv ? will : done);
  const renamed = entries.flatMap((x) => (x.report.renamed ?? []).map((r) => ({ ...r, source: x.source })));
  const bytes = sum((r) => r.bytes ?? 0);
  const stat = (cls: string, n: number, label: string) =>
    `<tr><td class="n ${n ? cls : 'muted'}">${n}</td><td>${e(label)}</td></tr>`;

  const summary = `<table class="rep">
${stat('ok', requests, w('requests imported', 'requests to import'))}
${stat('ok', collections, w('collections created', 'collections to create'))}
${stat('ok', folders, w('sub-folders created', 'sub-folders to create'))}
${stat('ok', environments, w('environments added to environments.json', 'environments to add to environments.json'))}
${stat('ok', files.length, w('files written', 'files to write'))}
${stat('warn', renamed.length, w('names changed to avoid overwriting', 'names that will change to avoid overwriting'))}
${stat('muted', secretsMoved, w('secret values moved to .env files (names listed below)', 'secret values to move to .env files (names listed below)'))}
${stat('warn', unreadableCount, 'encrypted environment variables not imported')}
${stat('warn', warnings.length, 'warnings')}
${stat('muted', skipped.length, 'items skipped')}
</table>`;

  const colRows = entries
    .flatMap((x) =>
      x.report.collections.map(
        (c) => `<tr><td>${e(c.name)}</td><td class="mono">${e(rel(root, c.dir))}/</td><td>${c.requests}</td><td>${c.folders}</td><td class="muted">${e(x.source)}</td></tr>`,
      ),
    )
    .join('');
  const collectionsHtml = colRows
    ? `<table class="grid"><thead><tr><th>Collection</th><th>Folder</th><th>Requests</th><th>Sub-folders</th><th>Source</th></tr></thead><tbody>${colRows}</tbody></table>`
    : '<p class="muted none">None.</p>';

  const envNames = reports.flatMap((r) => r.environments);
  const envHtml = envNames.length ? `<p>${envNames.map((n) => `<span class="pill">${e(n)}</span>`).join(' ')}</p>` : '<p class="muted none">None.</p>';

  const secretRows = secrets
    .map((s) => {
      const kept = s.keys.filter((k) => !s.added.includes(k));
      const note = kept.length ? `<div class="muted">Already present, ${w('left', 'will be left')} unchanged: ${names(kept)}</div>` : '';
      return `<tr><td class="mono">${e(rel(root, s.file))}</td><td>${s.environment !== undefined ? `environment <span class="pill">${e(s.environment)}</span>` : 'request auth/headers'}</td><td>${names(s.keys)}${note}</td></tr>`;
    })
    .join('');
  const secretsHtml = secretRows
    ? `<p class="muted">${pv ? 'Secret values will be replaced with <code>{{NAME}}</code> placeholders and written only to the .env files below.' : 'Secret values were replaced with <code>{{NAME}}</code> placeholders and written only to the .env files below.'} New names are appended; existing names are never overwritten. Keep these files out of git. Values are not shown here.</p>
<table class="grid"><thead><tr><th>File</th><th>For</th><th>Variable names</th></tr></thead><tbody>${secretRows}</tbody></table>`
    : `<p class="muted none">${w('No secrets were detected.', 'No secrets detected.')}</p>`;
  const unreadableHtml = unreadable.length
    ? `<table class="grid"><thead><tr><th>Environment</th><th>Variables (add values to)</th><th>Names</th></tr></thead><tbody>${unreadable
        .map((u) => `<tr><td><span class="pill">${e(u.environment)}</span></td><td class="mono">.env.${e(slugify(u.environment))}</td><td>${names(u.keys)}</td></tr>`)
        .join('')}</tbody></table>`
    : '<p class="muted none">None.</p>';

  const tag = (s: string) => (s ? `<span class="pill">${e(s)}</span> ` : '');
  const warnHtml = warnings.length
    ? `<ul class="items warn-list">${warnings.map((w) => `<li>${tag(w.source)}${e(w.text)}</li>`).join('')}</ul>`
    : '<p class="muted none">None.</p>';
  const skipHtml = skipped.length
    ? `<ul class="items">${skipped.map((s) => `<li>${tag(s.source)}${e(s.text)}</li>`).join('')}</ul>`
    : '<p class="muted none">Nothing was skipped.</p>';

  const sources = entries.map((x) => x.source);
  const head = requests || environments ? '<span class="ok">&#10003;</span>' : '<span class="warn">&#9888;</span>';
  const renamedHtml = renamed.length
    ? `<ul class="items">${renamed.map((r) => `<li>${tag(r.source)}${r.kind} <code>${e(r.from)}</code> ${w('was', 'will be')} ${r.kind === 'collection' ? 'written as' : 'added as'} <code>${e(r.to)}</code> (the name is taken)</li>`).join('')}</ul>`
    : `<p class="muted none">No conflicts: every name is free.</p>`;
  const csp = pv && assets.nonce ? `default-src 'none'; style-src ${assets.cspSource}; script-src 'nonce-${e(assets.nonce)}';` : `default-src 'none'; style-src ${assets.cspSource};`;
  const actions = pv
    ? `<div class="actions"><button class="btn" type="button" data-act="import">Import</button> <button class="btn2" type="button" data-act="cancel">Cancel</button> <span class="muted">Nothing has been written yet. ${bytes ? `About ${Math.max(1, Math.round(bytes / 1024))} KB of request files.` : ''}</span></div>`
    : '';
  const script = pv && assets.nonce
    ? `<script nonce="${e(assets.nonce)}">(function(){const v=acquireVsCodeApi();const d=(t)=>{for(const b of document.querySelectorAll('.actions button'))b.disabled=true;v.postMessage({type:t});};for(const b of document.querySelectorAll('.actions button'))b.addEventListener('click',()=>d(b.dataset.act==='import'?'import':'cancel'));})();</script>`
    : '';

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${e(assets.baseCss)}"><link rel="stylesheet" href="${e(assets.importCss)}"><title>${pv ? 'Import preview' : 'Import report'}</title></head>
<body><div class="page">
${input.notice ? `<p class="banner warn" role="alert">${e(input.notice)}</p>` : ''}
<h2>${pv ? `Import preview: ${requests} request(s) and ${environments} environment(s)` : `${head} Imported ${requests} request(s) and ${environments} environment(s)`}</h2>
<p class="muted">From ${sources.map((s) => `<span class="pill">${e(s)}</span>`).join(' ') || 'nothing'}. ${pv ? 'Source data is only read, never changed. Existing files are never overwritten. Review the plan, then Import or Cancel.' : 'Source data was only read, never changed. Existing files were never overwritten.'}</p>
${actions}
${summary}
<h3>Conflicts (${renamed.length})</h3>${renamedHtml}
<h3>Collections</h3>${collectionsHtml}
<h3>Environments</h3>${envHtml}
<h3>${w('Files written', 'Files to write')} (${files.length})</h3>${list(files.map((f) => rel(root, f)), 'None.', 'mono')}
<h3>Secrets</h3>${secretsHtml}
<h3>Unreadable environment variables</h3>${unreadableHtml}
<h3>Warnings (${warnings.length})</h3>${warnHtml}
<h3>Skipped (${skipped.length})</h3>${skipHtml}
${actions}
</div>${script}</body></html>`;
}

/**
 * Re-import warning (pure): when an import would create "-2" copies because the
 * collection or environment names are taken, say so plainly before anything is
 * written. Undefined when nothing would be renamed.
 */
export function reimportWarning(renamed: { kind: 'collection' | 'environment'; from: string; to: string }[]): string | undefined {
  if (!renamed.length) return undefined;
  const shown = renamed.slice(0, 5).map((r) => `${r.kind} "${r.from}" would be added as "${r.to}"`);
  if (renamed.length > 5) shown.push(`and ${renamed.length - 5} more`);
  return `This looks like a re-import: ${shown.join('; ')}. Nothing is overwritten; you would get a second copy. To replace instead, delete or rename the existing one first.`;
}
