import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { newRequest } from '../src/model/schema';
import { ImportResult } from '../src/importers/types';
import { formatReport, writeImport } from '../src/importers/writer';
import { importReportHtml } from '../src/ui/importReportView';

const assets = { cspSource: 'vscode-resource:', baseCss: 'base.css', importCss: 'import.css' };

function fixture(): ImportResult {
  const a = newRequest('<img src=x onerror=alert(1)>');
  a.auth = { type: 'bearer', token: 'sk_live_REQUEST_SECRET_123' };
  const b = newRequest('List');
  return {
    source: 'Thunder <script>',
    collections: [{ name: 'Col<b>', requests: [a], folders: [{ name: 'sub', requests: [b], folders: [] }] }],
    environments: [
      {
        name: 'prod"<x>',
        vars: { baseUrl: 'https://api.example.com', apiToken: 'ENV_SECRET_VALUE_456', custom: 'MARKED_SECRET_789' },
        secretKeys: ['custom'],
        unreadable: ['encKey<i>'],
      },
    ],
    warnings: ['Script dropped in <script>alert(2)</script>'],
    skipped: ['bad.json: not JSON & <svg>'],
  };
}

function run(r: ImportResult) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-rep-'));
  const report = writeImport(r, root, path.join(root, 'api'));
  return { root, report };
}

describe('import report view', () => {
  it('shows correct counts, files, secret names but never secret values, and escapes everything', () => {
    const { root, report } = run(fixture());
    const html = importReportHtml({ root, entries: [{ source: 'Thunder <script>', report }], skippedSources: ['other.json: unsupported <b>'] }, assets);

    expect(report.requests).toBe(2);
    expect(html).toContain('Imported 2 request(s) and 1 environment(s)');
    expect(html).toMatch(/<td class="n ok">2<\/td><td>requests imported/);
    expect(html).toMatch(/<td class="n ok">1<\/td><td>collections created/);
    expect(html).toMatch(/<td class="n ok">1<\/td><td>sub-folders created/);
    // 2 request files + environments.json
    expect(report.files).toHaveLength(3);
    expect(html).toMatch(/<td class="n ok">3<\/td><td>files written/);
    expect(html).toContain('api/environments.json');
    expect(html).not.toContain(root);

    // secret names shown, values never
    for (const v of ['sk_live_REQUEST_SECRET_123', 'ENV_SECRET_VALUE_456', 'MARKED_SECRET_789']) expect(html).not.toContain(v);
    expect(html).toContain('<code>apiToken</code>');
    expect(html).toContain('<code>custom</code>');
    expect(html).toContain('<code>encKey&lt;i&gt;</code>');

    // no raw markup from data
    expect(html).not.toMatch(/<script|<img|<svg|<b>|<x>|<i>/);
    expect(html).toContain('&lt;script&gt;alert(2)&lt;/script&gt;');
    expect(html).toContain('not JSON &amp; &lt;svg&gt;');
    expect(html).toContain('unsupported &lt;b&gt;');
    expect(html).toContain("default-src 'none'; style-src vscode-resource:;");

    // structured additions do not change the text report
    expect(formatReport(report)).toContain('Imported 2 request(s) in 1 collection(s).');
  });

  it('renders "None" text for empty sections', () => {
    const { root, report } = run({ source: 'cURL', collections: [{ name: 'c', requests: [newRequest('x')], folders: [] }], environments: [], warnings: [], skipped: [] });
    const html = importReportHtml({ root, entries: [{ source: 'cURL', report }], skippedSources: [] }, assets);
    expect(html).toContain('Nothing was skipped.');
    expect(html).toContain('No secrets were detected.');
    expect(html).toMatch(/Warnings \(0\)<\/h3><p class="muted none">None\.<\/p>/);
    expect(html).toMatch(/Unreadable environment variables<\/h3><p class="muted none">None\.<\/p>/);
  });
});
