/** File extension for a saved response body. */
export function responseExt(contentType: string, text: string): string {
  const ct = contentType.toLowerCase();
  if (ct.includes('json')) return 'json';
  if (ct.includes('html')) return 'html';
  if (ct.includes('xml')) return 'xml';
  if (ct.includes('csv')) return 'csv';
  if (/^\s*[[{]/.test(text)) { try { JSON.parse(text); return 'json'; } catch { /* not json */ } }
  return 'txt';
}
