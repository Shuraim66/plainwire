import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { CurlParseError, parseCurl, scrubCurlSecrets, shellQuote, tokenizeShell, toCurl } from '../src/curl';
import { newRequest } from '../src/model/schema';

const p = (cmd: string) => parseCurl(cmd);

describe('tokenizeShell', () => {
  it('handles single, double, ANSI-C quotes, escapes and continuations', () => {
    expect(tokenizeShell(`curl 'a b' "c \\"d\\" \\$e" f\\ g $'h\\n\\'i' "j"'k'l`)).toEqual(['curl', 'a b', 'c "d" $e', 'f g', "h\n'i", 'jkl']);
    expect(tokenizeShell('curl \\\n  -X POST \\\r\n  http://x')).toEqual(['curl', '-X', 'POST', 'http://x']);
    expect(tokenizeShell(`'it'\\''s'`)).toEqual(["it's"]);
    expect(tokenizeShell(`""`)).toEqual(['']);
    expect(tokenizeShell(`"a\\nb"`)).toEqual(['a\\nb']); // \n is literal inside double quotes
    expect(tokenizeShell(`$'\\x41\\u00e9'`)).toEqual(['Aé']);
  });

  it('never expands $vars, backticks or globs', () => {
    expect(tokenizeShell('curl $HOME `id` $(whoami) *.json')).toEqual(['curl', '$HOME', '`id`', '$(whoami)', '*.json']);
  });

  it('throws on unterminated quotes', () => {
    expect(() => tokenizeShell(`curl 'abc`)).toThrow(CurlParseError);
    expect(() => tokenizeShell(`curl "abc`)).toThrow(CurlParseError);
    expect(() => tokenizeShell(`curl $'abc`)).toThrow(CurlParseError);
  });
});

describe('parseCurl basics', () => {
  it('simple GET with query split into params', () => {
    const { request: r, warnings } = p(`curl 'https://api.example.test/v1/users?limit=10&q=a%20b&flag'`);
    expect(r.method).toBe('GET');
    expect(r.url).toBe('https://api.example.test/v1/users');
    expect(r.params).toEqual([{ name: 'limit', value: '10' }, { name: 'q', value: 'a b' }, { name: 'flag', value: '' }]);
    expect(r.name).toBe('GET api.example.test/v1/users');
    expect(warnings).toEqual([]);
  });

  it('rejects non-curl input and missing URL', () => {
    expect(() => p('wget http://x')).toThrow(CurlParseError);
    expect(() => p('')).toThrow(CurlParseError);
    expect(() => p('curl -s -H "A: b"')).toThrow(/no URL/);
    expect(() => p('curl -X')).toThrow(/needs a value/);
  });

  it('accepts $ prompt, absolute curl path, curl.exe', () => {
    expect(p('$ curl http://x').request.url).toBe('http://x');
    expect(p('/usr/bin/curl http://x').request.url).toBe('http://x');
    expect(p('curl.exe http://x').request.url).toBe('http://x');
  });

  it('-X / --request / -XPOST / --request=PATCH, lowercase', () => {
    expect(p('curl -X put http://x').request.method).toBe('PUT');
    expect(p('curl -XDELETE http://x').request.method).toBe('DELETE');
    expect(p('curl --request=PATCH http://x').request.method).toBe('PATCH');
    expect(p('curl --request OPTIONS --url http://x').request.method).toBe('OPTIONS');
  });

  it('unsupported method warns and falls back to GET', () => {
    const r = p('curl -X PROPFIND http://x');
    expect(r.request.method).toBe('GET');
    expect(r.warnings[0]).toMatch(/PROPFIND/);
  });

  it('--url and positional, extra args warned', () => {
    expect(p('curl --url http://a').request.url).toBe('http://a');
    const r = p('curl http://a http://b');
    expect(r.request.url).toBe('http://a');
    expect(r.warnings.join()).toMatch(/http:\/\/b/);
  });

  it('drops URL fragment, keeps {{vars}} intact', () => {
    const r = p(`curl '{{baseUrl}}/users/{{id}}?x={{x}}#frag'`).request;
    expect(r.url).toBe('{{baseUrl}}/users/{{id}}');
    expect(r.params).toEqual([{ name: 'x', value: '{{x}}' }]);
  });
});

describe('parseCurl headers', () => {
  it('-H / --header / -H"..." / header with colons in value', () => {
    const r = p(`curl -H 'Accept: application/json' --header "X-Time: 12:30:00" -H'X-A:b' http://x`).request;
    expect(r.headers).toEqual([
      { name: 'Accept', value: 'application/json' },
      { name: 'X-Time', value: '12:30:00' },
      { name: 'X-A', value: 'b' },
    ]);
  });

  it('"Name;" means empty header, "Name:" removal is skipped with warning, bad header warned', () => {
    const r = p(`curl -H 'X-Empty;' -H 'Accept:' -H 'garbage' http://x`);
    expect(r.request.headers).toEqual([{ name: 'X-Empty', value: '' }]);
    expect(r.warnings).toHaveLength(2);
  });

  it('Authorization: Bearer becomes bearer auth', () => {
    const r = p(`curl -H 'Authorization: Bearer abc.def' http://x`).request;
    expect(r.auth).toEqual({ type: 'bearer', token: 'abc.def' });
    expect(r.headers).toEqual([]);
  });

  it('-A, -e, -b cookie string; -b file warned', () => {
    const r = p(`curl -A 'UA/1' -e 'http://ref' -b 'a=1; b=2' http://x`).request;
    expect(r.headers).toEqual([{ name: 'User-Agent', value: 'UA/1' }, { name: 'Referer', value: 'http://ref' }, { name: 'Cookie', value: 'a=1; b=2' }]);
    expect(p('curl -b cookies.txt http://x').warnings[0]).toMatch(/cookies/);
  });
});

describe('parseCurl bodies', () => {
  it('-d implies POST; form pairs become form-urlencoded', () => {
    const r = p(`curl -d 'a=1' -d 'b=hello%20world' http://x`).request;
    expect(r.method).toBe('POST');
    expect(r.body).toEqual({ type: 'form-urlencoded', form: [{ name: 'a', value: '1' }, { name: 'b', value: 'hello world' }] });
  });

  it('JSON via Content-Type header with --data-raw, multiline continuation', () => {
    const cmd = `curl -X POST 'https://x/api' \\
  -H 'Content-Type: application/json' \\
  --data-raw '{"name":"Ada","tags":["a&b"]}'`;
    const r = p(cmd).request;
    expect(r.body).toEqual({ type: 'json', content: '{"name":"Ada","tags":["a&b"]}' });
    expect(r.headers).toEqual([]); // redundant application/json dropped; json body type sets it
  });

  it('JSON-looking -d without Content-Type: imported as JSON with a warning', () => {
    const r = p(`curl -d '{"a":1}' http://x`);
    expect(r.request.body.type).toBe('json');
    expect(r.warnings[0]).toMatch(/looks like JSON/);
  });

  it('--json sets body, Accept, POST', () => {
    const r = p(`curl --json '{"a":1}' http://x`).request;
    expect(r.method).toBe('POST');
    expect(r.body).toEqual({ type: 'json', content: '{"a":1}' });
    expect(r.headers).toEqual([{ name: 'Accept', value: 'application/json' }]);
  });

  it('--data-binary keeps newlines; -d strips them (curl behaviour)', () => {
    expect(p(`curl -H 'Content-Type: text/plain' --data-binary $'l1\\nl2' http://x`).request.body).toEqual({ type: 'text', content: 'l1\nl2' });
    expect(p(`curl -H 'Content-Type: text/plain' -d $'l1\\nl2' http://x`).request.body).toEqual({ type: 'text', content: 'l1l2' });
  });

  it('xml body by content type', () => {
    expect(p(`curl -H 'Content-Type: application/xml' -d '<a/>' http://x`).request.body).toEqual({ type: 'xml', content: '<a/>' });
  });

  it('non-form text without content type keeps curl default content-type header', () => {
    const r = p(`curl -d 'just text' http://x`).request;
    expect(r.body).toEqual({ type: 'text', content: 'just text' });
    expect(r.headers).toEqual([{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }]);
  });

  it('--data-urlencode forms', () => {
    const r = p(`curl --data-urlencode 'q=a b&c' --data-urlencode '=x y' http://x`).request;
    expect(r.body.type).toBe('text');
    expect(r.body.content).toBe('q=a%20b%26c&x%20y');
    const f = p(`curl --data-urlencode 'name@file.txt' http://x`);
    expect(f.warnings[0]).toMatch(/file/);
  });

  it('@file bodies are never read at import: -d @ / --json @ warned, --data-binary @file becomes a binary body path', () => {
    const r = p(`curl -d @/etc/passwd --data-binary @body.bin --json @x.json http://x`);
    expect(r.request.body).toEqual({ type: 'binary', file: 'body.bin' });
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings.every((w) => /never read|not supported/.test(w))).toBe(true);
    const only = p(`curl -d @/etc/passwd --json @x.json http://x`);
    expect(only.request.body.type).toBe('none');
  });

  it('-G moves data into the query string and keeps GET', () => {
    const r = p(`curl -G 'http://x/s?a=1' -d 'q=hello world' --data-urlencode 'z=1&2'`).request;
    expect(r.method).toBe('GET');
    expect(r.body).toEqual({ type: 'none' });
    expect(r.params).toEqual([{ name: 'a', value: '1' }, { name: 'q', value: 'hello world' }, { name: 'z', value: '1&2' }]);
  });

  it('-F form fields: plain kept, @file becomes a file field (path only), ;type stripped, multipart header removed', () => {
    const r = p(`curl -F 'name=Ada' -F 'avatar=@me.png' -F 'doc=@"dir/a b.pdf";type=application/pdf;filename=report.pdf' -F 'meta={"a":1};type=application/json' --form-string 'raw=@literal' -F 'x=<in.txt' -H 'Content-Type: multipart/form-data' http://x/up`);
    expect(r.request.method).toBe('POST');
    expect(r.request.body).toEqual({ type: 'form-data', form: [
      { name: 'name', value: 'Ada' },
      { name: 'avatar', value: 'me.png', type: 'file' },
      { name: 'doc', value: 'dir/a b.pdf', type: 'file', contentType: 'application/pdf', fileName: 'report.pdf' },
      { name: 'meta', value: '{"a":1}' },
      { name: 'raw', value: '@literal' },
    ] });
    expect(r.request.headers).toEqual([]);
    expect(r.warnings.join()).toMatch(/x: field value read from a file/);
    // Round trip: exported as -F with @"path", text fields stay --form-string.
    expect(toCurl(r.request)).toBe(`curl -X POST --url 'http://x/up' --form-string 'name=Ada' -F 'avatar=@"me.png"' -F 'doc=@"dir/a b.pdf";type=application/pdf;filename="report.pdf"' --form-string 'meta={"a":1}' --form-string 'raw=@literal'`);
    const bin = p(`curl --data-binary @data.bin http://x/up`).request;
    expect(toCurl(bin)).toBe(`curl -X POST --url 'http://x/up' -H 'Content-Type: application/octet-stream' --data-binary '@data.bin'`);
  });

  it('body with GET is warned', () => {
    expect(p(`curl -X GET -d 'a=1' http://x`).warnings.join()).toMatch(/will not be sent/);
  });
});

describe('parseCurl auth and flags', () => {
  it('-u user:pass and --user=user (no password warns)', () => {
    expect(p('curl -u ada:s3cr:et http://x').request.auth).toEqual({ type: 'basic', username: 'ada', password: 's3cr:et' });
    const r = p('curl --user=ada http://x');
    expect(r.request.auth).toEqual({ type: 'basic', username: 'ada', password: '' });
    expect(r.warnings[0]).toMatch(/prompt/);
  });

  it('ignores -s -v -L --compressed -i -o file -m 5 etc. silently', () => {
    const r = p('curl -sSL -v --compressed -i -o out.txt -m 5 --connect-timeout 3 --retry 2 -w "%{http_code}" http://x');
    expect(r.warnings).toEqual([]);
    expect(r.request.url).toBe('http://x');
    expect(r.request.settings).toEqual({ timeoutMs: 5000 });
  });

  it('-k / --insecure produce a warning (also inside a cluster)', () => {
    expect(p('curl -k http://x').warnings[0]).toMatch(/certificate verification/);
    expect(p('curl --insecure http://x').warnings[0]).toMatch(/certificate verification/);
    expect(p('curl -sk http://x').warnings[0]).toMatch(/certificate verification/);
    expect(p('curl -k http://x').request.settings).toEqual({ verifySsl: false });
    expect(p('curl http://x').request.settings).toBeUndefined();
  });

  it('-m / --max-time map to settings.timeoutMs; settings export as --insecure / --max-time', () => {
    expect(p('curl -m 2.5 http://x').request.settings).toEqual({ timeoutMs: 2500 });
    const r = p('curl -k --max-time 3 http://x').request;
    expect(toCurl(r)).toBe("curl --insecure --max-time 3 --url 'http://x'");
  });

  it('cluster with trailing arg option: -sXPOST, -su user:pw', () => {
    expect(p('curl -sXPOST http://x').request.method).toBe('POST');
    expect(p('curl -su a:b http://x').request.auth).toEqual({ type: 'basic', username: 'a', password: 'b' });
  });

  it('-I is HEAD; proxy/cert warned; unknown options warned not fatal', () => {
    expect(p('curl -I http://x').request.method).toBe('HEAD');
    expect(p('curl -x http://proxy:8080 http://x').warnings[0]).toMatch(/proxy/);
    expect(p('curl --frobnicate http://x').warnings[0]).toMatch(/Unknown option --frobnicate/);
  });

  it('-- ends options', () => {
    expect(p('curl -- -weird-host').request.url).toBe('-weird-host');
  });

  it('Chrome "Copy as cURL (bash)" sample', () => {
    const cmd = `curl 'https://api.example.test/graphql' \\
  -H 'accept: */*' \\
  -H 'content-type: application/json' \\
  -H $'x-note: it\\'s' \\
  --data-raw $'{"query":"{ me { id } }","note":"it\\'s"}' \\
  --compressed`;
    const r = p(cmd);
    expect(r.request.method).toBe('POST');
    expect(r.request.body).toEqual({ type: 'json', content: `{"query":"{ me { id } }","note":"it's"}` });
    expect(r.request.headers).toEqual([{ name: 'accept', value: '*/*' }, { name: 'x-note', value: "it's" }]);
    expect(r.warnings).toEqual([]);
  });
});

describe('toCurl', () => {
  it('shellQuote handles quotes, $, backticks, newlines', () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    expect(shellQuote('$(rm -rf /)')).toBe(`'$(rm -rf /)'`);
  });

  it('renders method, url+params, headers, auth, json body', () => {
    const r = newRequest('x', 'POST', '{{base}}/u');
    r.params = [{ name: 'a b', value: 'c&d' }, { name: 'off', value: '1', enabled: false }];
    r.headers = [{ name: 'X-T', value: "it's" }];
    r.auth = { type: 'bearer', token: '{{TOKEN}}' };
    r.body = { type: 'json', content: '{"a":1}' };
    expect(toCurl(r)).toBe(
      `curl -X POST --url '{{base}}/u?a%20b=c%26d' -H 'X-T: it'\\''s' -H 'Authorization: Bearer {{TOKEN}}' -H 'Content-Type: application/json' --data-raw '{"a":1}'`,
    );
    expect(toCurl(r, [{ base: 'https://h', TOKEN: 't0k' }])).toBe(
      `curl -X POST --url 'https://h/u?a%20b=c%26d' -H 'X-T: it'\\''s' -H 'Authorization: Bearer t0k' -H 'Content-Type: application/json' --data-raw '{"a":1}'`,
    );
  });

  it('GET without -X, HEAD as --head, form-data as --form-string, urlencoded as --data-raw', () => {
    expect(toCurl(newRequest('g', 'GET', 'http://x'))).toBe(`curl --url 'http://x'`);
    expect(toCurl(newRequest('h', 'HEAD', 'http://x'))).toBe(`curl --head --url 'http://x'`);
    const f = newRequest('f', 'POST', 'http://x');
    f.body = { type: 'form-data', form: [{ name: 'file', value: '@/etc/passwd' }] };
    expect(toCurl(f)).toBe(`curl -X POST --url 'http://x' --form-string 'file=@/etc/passwd'`);
    const u = newRequest('u', 'PUT', 'http://x');
    u.body = { type: 'form-urlencoded', form: [{ name: 'a', value: '1 2' }] };
    expect(toCurl(u)).toBe(`curl -X PUT --url 'http://x' --data-raw 'a=1+2'`);
    const b = newRequest('b', 'GET', 'http://x');
    b.auth = { type: 'basic', username: 'u', password: 'p' };
    expect(toCurl(b)).toBe(`curl --url 'http://x' -H 'Authorization: Basic dTpw'`);
  });

  it('output is safe in a real POSIX shell: sh sees exactly the intended argv (printf, not curl)', () => {
    const nasty = `a'b"c$HOME\`id\`$(whoami)\\n;|&*?[x] ~ \n end 🚀`;
    const r = newRequest('n', 'POST', 'http://x/p');
    r.headers = [{ name: 'X-N', value: nasty }];
    r.body = { type: 'text', content: nasty };
    const cmd = toCurl(r);
    const argsPart = cmd.replace(/^curl /, '');
    // Run printf through sh to dump argv; nothing networked is executed.
    const out = execFileSync('sh', ['-c', `printf '%s\\0' ${argsPart}`], { encoding: 'utf8' }).split('\0').slice(0, -1);
    expect(out).toEqual(['-X', 'POST', '--url', 'http://x/p', '-H', `X-N: ${nasty}`, '-H', 'Content-Type: text/plain', '--data-raw', nasty]);
  });

  it('round-trips through parseCurl', () => {
    const r = newRequest('rt', 'PATCH', 'https://api.example.test/items/7');
    r.params = [{ name: 'q', value: 'x y' }];
    r.headers = [{ name: 'X-Trace', value: "o'neil" }];
    r.auth = { type: 'basic', username: 'u', password: 'p:w' };
    r.body = { type: 'json', content: '{\n  "a": "it\'s"\n}' };
    const back = parseCurl(toCurl(r)).request;
    expect(back.method).toBe('PATCH');
    expect(back.url).toBe('https://api.example.test/items/7');
    expect(back.params).toEqual(r.params);
    expect(back.body).toEqual(r.body);
    // Basic auth exported as a header stays a header on re-import (decodable, but not re-split).
    expect(back.headers).toEqual([{ name: 'X-Trace', value: "o'neil" }, { name: 'Authorization', value: 'Basic dTpwOnc=' }]);

    const f = newRequest('f', 'POST', 'http://x');
    f.body = { type: 'form-data', form: [{ name: 'a', value: '@notafile' }, { name: 'b', value: '1' }] };
    expect(parseCurl(toCurl(f)).request.body).toEqual(f.body);
  });
});

describe('scrubCurlSecrets', () => {
  it('moves bearer tokens, basic passwords and secret headers into vars', () => {
    const { request } = parseCurl(`curl https://x.test -H 'Authorization: Bearer abc123' -H 'X-API-Key: k1' -H 'Accept: text/plain'`);
    request.name = 'List users';
    const vars = scrubCurlSecrets(request);
    expect(Object.values(vars).sort()).toEqual(['abc123', 'k1']);
    expect(JSON.stringify(request)).not.toContain('abc123');
    expect(JSON.stringify(request)).not.toContain('"k1"');
    expect(request.headers.find((h) => h.name === 'Accept')?.value).toBe('text/plain');
    const basic = parseCurl(`curl -u bob:hunter2 https://x.test`).request;
    const v2 = scrubCurlSecrets(basic);
    expect(Object.values(v2)).toEqual(['hunter2']);
    expect(basic.auth).toMatchObject({ type: 'basic', username: 'bob' });
    expect(JSON.stringify(basic)).not.toContain('hunter2');
  });

  it('keeps templates and avoids taken keys', () => {
    const { request } = parseCurl(`curl https://x.test -H 'Authorization: Bearer {{TOKEN}}' -H 'Cookie: s=1'`);
    request.name = 'a';
    const first = scrubCurlSecrets(JSON.parse(JSON.stringify(request)));
    const key = Object.keys(first)[0];
    const second = scrubCurlSecrets(request, [key]);
    expect(Object.keys(second)[0]).not.toBe(key);
    expect(JSON.stringify(request)).toContain('{{TOKEN}}');
  });
});
