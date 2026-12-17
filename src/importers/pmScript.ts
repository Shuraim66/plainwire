/**
 * Postman pm.* script -> Plainwire pw.* script (docs/SCRIPTING.md).
 * Mechanical rename of the APIs the sandbox implements; every use of an API it
 * does not implement is reported (the script is kept, never silently dropped,
 * and will fail at that line with an honest error if it is reached).
 */
export interface PmConversion {
  code: string;
  /** Unsupported APIs found, e.g. "pm.sendRequest" (deduplicated, in order). */
  unsupported: string[];
}

/** pm.* members the sandbox implements (renamed to pw.*). */
const SUPPORTED = ['variables', 'environment', 'collectionVariables', 'globals', 'request', 'response', 'test', 'expect', 'info'];

const UNSUPPORTED_PATTERNS: [RegExp, string][] = [
  [/\bpm\.sendRequest\b/, 'pm.sendRequest (network access is not available to scripts)'],
  [/\bpm\.cookies\b/, 'pm.cookies'],
  [/\bpm\.iterationData\b/, 'pm.iterationData'],
  [/\bpm\.visualizer\b/, 'pm.visualizer'],
  [/\bpm\.execution\b/, 'pm.execution (setNextRequest/skipRequest)'],
  [/\bpm\.vault\b/, 'pm.vault'],
  [/\bpm\.require\b/, 'pm.require'],
  [/\bpostman\.\w+/, 'postman.* (legacy API)'],
  [/\b(tests|responseBody|responseCode|responseHeaders|responseTime|globals|environment)\s*\[/, 'legacy tests[]/responseBody globals'],
  [/\brequire\s*\(/, 'require() (no modules in scripts)'],
  [/\b(setTimeout|setInterval)\s*\(/, 'timers (scripts are synchronous)'],
  [/\b(xml2Json|atob|btoa|CryptoJS|_\.|cheerio|moment)\b/, 'Postman sandbox library (CryptoJS, lodash, xml2Json, atob/btoa, cheerio, moment)'],
  [/\bimport\s*\(/, 'import()'],
];

export function convertPmScript(src: string): PmConversion {
  const unsupported: string[] = [];
  for (const [re, label] of UNSUPPORTED_PATTERNS) if (re.test(src) && !unsupported.includes(label)) unsupported.push(label);
  // Any other pm.<member> we do not know.
  for (const m of src.matchAll(/\bpm\.([A-Za-z_$][\w$]*)/g)) {
    const label = `pm.${m[1]}`;
    if (!SUPPORTED.includes(m[1]) && !unsupported.some((u) => u.startsWith(label))) unsupported.push(label);
  }
  // pm.response.to.be.ok / have.jsonBody etc. are not implemented by the expect subset.
  for (const m of src.matchAll(/\bpm\.response\.to\.(?:be|have|not)\.(?:not\.)?([A-Za-z]+)/g)) {
    if (!['status', 'header'].includes(m[1])) {
      const label = `pm.response.to...${m[1]}`;
      if (!unsupported.includes(label)) unsupported.push(label);
    }
  }
  // Postman's pm.response.status is the reason phrase ("OK"); pw.response.status is the number, statusText the phrase.
  const code = src.replace(/\bpm\.response\.status\b/g, 'pm.response.statusText').replace(/\bpm\.(?=[A-Za-z_$])/g, 'pw.');
  return { code, unsupported };
}
