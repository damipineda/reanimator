// Local upload app (src/app/server.ts): loopback binding, Host/Origin checks,
// upload validation, /runs static serving (traversal, CORS only there) and the
// SSE relay of the CLI's progress. The converter is replaced by a fake script
// (spawnConvert option) so no FFDec, browser or LLM is involved; every server
// gets its own temp repoRoot.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { startServer } from '../src/app/server.ts';

const BANNER = 'Verification only works for lunar-lander.swf; other files are converted but NOT verified.';
const FAKE_KEY = 'sk-fake-SECRET-0123456789abcdef';
const OTHER_KEY = 'other-provider-secret-42';
const MAX = 64 * 1024;

// ---- synthetic SWFs (same layout as tests/swf-validate.test.mjs) -----------
const u16 = (n) => [n & 0xff, (n >> 8) & 0xff];
const u32 = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
const tag = (code, payload = []) => [...u16((code << 6) | payload.length), ...payload];
// RECT with Nbits=0 (one byte), 24 fps, 1 frame
function swf(tags, sig = 'FWS', version = 8) {
  const body = Buffer.from([0x00, 0, 24, ...u16(1), ...tags.flat(), ...tag(0)]);
  const head = Buffer.from([...Buffer.from(sig, 'latin1'), version, ...u32(8 + body.length)]);
  return Buffer.concat([head, sig === 'CWS' ? zlib.deflateSync(body) : body]);
}
const AS2_SWF = swf([tag(12, [0]), tag(1)]);
const AS3_SWF = swf([tag(69, [0x08, 0, 0, 0]), tag(1)], 'FWS', 10);
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// ---- fake converter: prints progress, leaks the key, writes a run dir -------
const FAKE_SCRIPT = String.raw`
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const [cmd, swfRel, ...rest] = process.argv.slice(2);
const bytes = fs.readFileSync(swfRel);
const sha = crypto.createHash('sha256').update(bytes).digest('hex');
const p = (o) => process.stdout.write('@@progress ' + JSON.stringify(o) + '\n');
console.log('args: ' + JSON.stringify(process.argv.slice(2)));
p({ stage: 'extract', status: 'start' });
p({ stage: 'extract', status: 'ok', detail: '2 files exported with FFDec' });
p({ stage: 'analyzer', status: 'start' });
console.log('key in stdout: ' + process.env.REANIMATOR_LLM_API_KEY);
console.error('key in stderr: ' + process.env.OTHER_API_KEY + ' and quoted ' + JSON.stringify(process.env.REANIMATOR_LLM_API_KEY));
p({ stage: 'analyzer', status: 'ok', detail: 'detail with ' + process.env.REANIMATOR_LLM_API_KEY });
console.log('@@progress {this is not json');
p({ stage: 'notAStage', status: 'ok' });
await new Promise((r) => setTimeout(r, Number(process.env.FAKE_DELAY_MS || 0)));
const runDir = path.join('work', 'convert', sha.slice(0, 16));
fs.mkdirSync(path.join(runDir, 'build', 'src'), { recursive: true });
fs.writeFileSync(path.join(runDir, 'build', 'index.html'), '<!doctype html><script type="module" src="src/main.js"></script>');
fs.writeFileSync(path.join(runDir, 'build', 'src', 'main.js'), 'console.log(1);');
fs.writeFileSync(path.join(runDir, 'report.html'), '<!doctype html><h1>report</h1>');
const rec = {
  schemaVersion: 1, input: { file: path.basename(swfRel), sha256: sha, bytes: bytes.length },
  startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), wallSeconds: 1,
  config: { provider: 'anthropic', model: 'replay-fixture', baseUrlHost: '127.0.0.1:8797', providerKind: 'local-test-server', promptHashes: {}, maxRepairAttempts: 2 },
  stages: [
    { name: 'extract', status: 'ok', ms: 1, detail: '2 files' },
    { name: 'analyzer', status: 'ok', ms: 1, detail: 'ok' },
    { name: 'rewriter', status: 'ok', ms: 1, detail: 'ok' },
    { name: 'loadCheck', status: 'ok', ms: 1, detail: 'loaded cleanly after 1 repair attempt(s)' },
    { name: 'verify', status: 'failed', ms: 1, detail: 'boom ' + process.env.REANIMATOR_LLM_API_KEY },
    { name: 'report', status: 'ok', ms: 0, detail: 'rendered' },
  ],
  llm: { calls: [], totals: { liveCalls: 3, cachedCalls: 1, liveInputTokens: 1200, liveOutputTokens: 3400, savedInputTokens: 10, savedOutputTokens: 20, estimatedCostUsd: null, priceConfigured: false } },
  analyzer: null,
  rewriter: { files: [], assumptions: [], buildDir: runDir },
  loadCheck: { attempts: [{ attempt: 1, ok: false, errors: ['SyntaxError: x'], warnings: [] }, { attempt: 2, ok: true, errors: [], warnings: [] }], finalOk: true },
  verification: { status: 'FAIL', reason: null, scenarios: [{ scenarioId: 'free-fall', status: 'PASS', notes: null }, { scenarioId: 'soft-landing', status: 'FAIL', notes: 'n=1' }] },
  distance: { headline: 'matched the original on 1, differed on 1. It is NOT equivalent', facts: [], notMeasured: [] },
  honestyNotes: ['fixture'],
  outcome: 'failed', failure: { stage: 'verify', reason: 'verifier crashed with key ' + process.env.REANIMATOR_LLM_API_KEY },
};
fs.writeFileSync(path.join(runDir, 'run-record.json'), JSON.stringify(rec));
p({ stage: 'report', status: 'ok', detail: path.join(runDir, 'report.html') });
process.exit(1);
`;

// ---- HTTP helpers -----------------------------------------------------------
function request(port, { method = 'GET', path: p = '/', headers = {}, body, chunks } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, body: data, json });
      });
    });
    req.on('error', reject);
    if (chunks) { for (const c of chunks) req.write(c); req.end(); }
    else req.end(body);
  });
}
const originFor = (port) => `http://127.0.0.1:${port}`;
const post = (port, body, headers = {}) => request(port, {
  method: 'POST', path: '/api/convert', body,
  headers: { Origin: originFor(port), 'Content-Type': 'application/octet-stream', 'X-Filename': 'my%20movie.swf', ...headers },
});

function readSse(port, jobId, headers = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SSE timeout')), 20000);
    http.get({ host: '127.0.0.1', port, path: `/api/jobs/${jobId}/events`, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        clearTimeout(timer);
        const events = raw.split('\n\n').filter((b) => b.includes('event: ')).map((b) => {
          const get = (k) => b.split('\n').find((l) => l.startsWith(k + ': '))?.slice(k.length + 2);
          return { id: Number(get('id')), event: get('event'), data: JSON.parse(get('data')) };
        });
        resolve({ status: res.statusCode, headers: res.headers, raw, events });
      });
    }).on('error', reject);
  });
}

// ---- fixtures -----------------------------------------------------------------
let tmp;
let app;
let fakeScript;
let lastArgs = null;
const SHA16 = 'abcdef0123456789';

function makeRoot(name) {
  const root = path.join(tmp, name);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{"secret":"do not serve me"}');
  return root;
}
const fakeSpawn = ({ repoRoot, args, env }) => {
  lastArgs = args;
  return spawn(process.execPath, [fakeScript, ...args.slice(0)], { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
};
const testEnv = (extra = {}) => ({ ...process.env, REANIMATOR_LLM_API_KEY: FAKE_KEY, OTHER_API_KEY: OTHER_KEY, FAKE_DELAY_MS: '600', ...extra });

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reanimator-app-'));
  fakeScript = path.join(tmp, 'fake-convert.mjs');
  fs.writeFileSync(fakeScript, FAKE_SCRIPT);
  const root = makeRoot('main');
  const b = path.join(root, 'work', 'convert', SHA16, 'build');
  fs.mkdirSync(path.join(b, 'src'), { recursive: true });
  fs.writeFileSync(path.join(b, 'index.html'), '<!doctype html><title>build</title>');
  fs.writeFileSync(path.join(b, 'src', 'main.js'), 'export {};');
  fs.writeFileSync(path.join(b, 'strings.json'), '{}');
  fs.writeFileSync(path.join(b, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  fs.writeFileSync(path.join(root, 'work', 'convert', SHA16, 'report.html'), '<!doctype html><title>report</title>');
  fs.writeFileSync(path.join(root, 'work', 'convert', SHA16, 'run-record.json'), '{}');
  app = await startServer({ port: 0, repoRoot: root, env: testEnv(), maxBytes: MAX, spawnConvert: fakeSpawn });
});
afterAll(async () => {
  await app?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---- tests ----------------------------------------------------------------------
describe('binding and Host/Origin checks', () => {
  it('listens on 127.0.0.1 only, on the port it reports', () => {
    const a = app.server.address();
    expect(a.address).toBe('127.0.0.1');
    expect(a.port).toBe(app.port);
    expect(app.port).toBeGreaterThan(0);
  });

  it('GET / serves the page with the banner for 127.0.0.1 and localhost hosts', async () => {
    for (const host of [`127.0.0.1:${app.port}`, `localhost:${app.port}`]) {
      const r = await request(app.port, { headers: { Host: host } });
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toMatch(/text\/html/);
      expect(r.body).toContain(BANNER);
      expect(r.body).toMatch(/sandbox="allow-scripts"/);
      expect(r.body).not.toMatch(/allow-same-origin/);
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
      expect(r.headers['x-frame-options']).toBe('DENY');
    }
  });

  it('rejects a foreign Host header with 403 (DNS rebinding)', async () => {
    for (const host of ['evil.example', `evil.example:${app.port}`, `127.0.0.1:${app.port + 1}`, '127.0.0.1', `0.0.0.0:${app.port}`]) {
      const r = await request(app.port, { headers: { Host: host } });
      expect(r.status, host).toBe(403);
    }
    const p = await post(app.port, AS2_SWF, { Host: `evil.example:${app.port}` });
    expect(p.status).toBe(403);
  });

  it('POST without Origin, with a foreign Origin or with Origin: null is 403', async () => {
    const noOrigin = await request(app.port, { method: 'POST', path: '/api/convert', body: AS2_SWF, headers: { 'Content-Type': 'application/octet-stream' } });
    expect(noOrigin.status).toBe(403);
    for (const origin of ['https://evil.example', 'null', `http://127.0.0.1:${app.port + 1}`, `https://127.0.0.1:${app.port}`, `http://localhost:${app.port}.evil.example`]) {
      const r = await post(app.port, AS2_SWF, { Origin: origin });
      expect(r.status, origin).toBe(403);
      expect(r.json.error).toBe('forbidden-origin');
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
    }
  });
});

describe('POST /api/convert validation', () => {
  it('non-SWF -> 400 with the validator message', async () => {
    const r = await post(app.port, Buffer.from('<html>hello</html>'));
    expect(r.status).toBe(400);
    expect(r.json.error).toBe('not-swf');
    expect(r.json.message).toMatch(/not a SWF/);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('oversize -> 413, by Content-Length and while streaming (chunked)', async () => {
    const big = Buffer.alloc(MAX + 1, 0x41);
    const r = await post(app.port, big);
    expect(r.status).toBe(413);
    expect(r.json.message).toMatch(/limit/);
    const chunked = await request(app.port, {
      method: 'POST', path: '/api/convert', chunks: [Buffer.alloc(MAX / 2), Buffer.alloc(MAX / 2), Buffer.alloc(1024)],
      headers: { Origin: originFor(app.port), 'Content-Type': 'application/octet-stream', 'Transfer-Encoding': 'chunked' },
    });
    expect(chunked.status).toBe(413);
  });

  it('AS3 synthetic SWF -> 422; LZMA (ZWS) -> 415; wrong Content-Type -> 415', async () => {
    const as3 = await post(app.port, AS3_SWF);
    expect(as3.status).toBe(422);
    expect(as3.json.error).toBe('as3');
    expect(as3.json.message).toMatch(/ActionScript 3/);
    const zws = await post(app.port, Buffer.concat([Buffer.from('ZWS'), Buffer.from([13, ...u32(100)]), Buffer.alloc(20)]));
    expect(zws.status).toBe(415);
    expect(zws.json.message).toMatch(/LZMA/);
    const ct = await post(app.port, AS2_SWF, { 'Content-Type': 'multipart/form-data; boundary=x' });
    expect(ct.status).toBe(415);
  });

  it('GET on /api/convert is 405 and unknown jobs are 404', async () => {
    expect((await request(app.port, { path: '/api/convert' })).status).toBe(405);
    expect((await request(app.port, { path: `/api/jobs/${crypto.randomUUID()}/events` })).status).toBe(404);
    expect((await request(app.port, { path: '/api/jobs/../../package.json/events' })).status).toBe(404);
  });
});

describe('/runs static files', () => {
  it('serves build files and the report with MIME types, ACAO * and a sandbox CSP', async () => {
    const cases = [
      [`/runs/${SHA16}/build/index.html`, /text\/html/],
      [`/runs/${SHA16}/build/`, /text\/html/],
      [`/runs/${SHA16}/build/src/main.js`, /text\/javascript/],
      [`/runs/${SHA16}/build/strings.json`, /application\/json/],
      [`/runs/${SHA16}/build/pic.svg`, /image\/svg\+xml/],
      [`/runs/${SHA16}/report.html`, /text\/html/],
    ];
    for (const [p, type] of cases) {
      const r = await request(app.port, { path: p });
      expect(r.status, p).toBe(200);
      expect(r.headers['content-type'], p).toMatch(type);
      expect(r.headers['access-control-allow-origin'], p).toBe('*');
      expect(r.headers['x-content-type-options']).toBe('nosniff');
    }
    expect((await request(app.port, { path: `/runs/${SHA16}/build/index.html` })).headers['content-security-policy']).toBe('sandbox allow-scripts');
    expect((await request(app.port, { path: `/runs/${SHA16}/report.html` })).headers['content-security-policy']).toBe('sandbox');
  });

  it('refuses traversal, encoded traversal, bad sha16 and files outside build/ + report.html', async () => {
    const bad = [
      '/runs/../package.json',
      '/runs/%2e%2e/package.json',
      '/runs/%2E%2E/%2E%2E/package.json',
      `/runs/${SHA16}/../../../package.json`,
      `/runs/${SHA16}/build/../../../../package.json`,
      `/runs/${SHA16}/build/%2e%2e/%2e%2e/%2e%2e/%2e%2e/package.json`,
      `/runs/${SHA16}/build/..%2f..%2f..%2f..%2fpackage.json`,
      `/runs/${SHA16}/build/..%5c..%5c..%5c..%5cpackage.json`,
      `/runs/${SHA16}/build/C:%5cWindows%5cwin.ini`,
      `/runs/${SHA16}/run-record.json`,
      `/runs/${SHA16}/`,
      `/runs/${SHA16}/build/nope.js`,
      '/runs/ABCDEF0123456789/build/index.html',
      '/runs/abcdef012345678/build/index.html',
      '/runs/abcdef0123456789a/build/index.html',
      '/runs/abcdef012345678g/build/index.html',
      '/%2e%2e/package.json',
      '/package.json',
    ];
    for (const p of bad) {
      const r = await request(app.port, { path: p });
      expect([400, 404], p).toContain(r.status);
      expect(r.body, p).not.toContain('do not serve me');
    }
    const enc = await request(app.port, { path: `/runs/${SHA16}/build/%E0%A4%A` });
    expect(enc.status).toBe(400);
  });

  it('POST to /runs is refused (no Origin -> 403)', async () => {
    const r = await request(app.port, { method: 'POST', path: `/runs/${SHA16}/build/index.html`, body: 'x' });
    expect(r.status).toBe(403);
  });
});

describe('conversion job: spawn, SSE relay, done summary, key scrubbing', () => {
  it('relays progress and logs, scrubs API keys, and sends the run-record summary', async () => {
    const root = path.join(tmp, 'main');
    const r = await post(app.port, AS2_SWF);
    expect(r.status).toBe(202);
    const { jobId } = r.json;
    expect(jobId).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.json.fileName).toBe('my movie.swf');
    expect(r.json.verifyExpected).toBe(false);
    const sha = sha256(AS2_SWF);
    expect(r.json.sha16).toBe(sha.slice(0, 16));
    // saved under uploads/<sha256>.swf, byte-identical
    expect(fs.readFileSync(path.join(root, 'uploads', `${sha}.swf`)).equals(AS2_SWF)).toBe(true);
    expect(lastArgs).toEqual(['convert', `uploads/${sha}.swf`, '--progress-jsonl']);

    // only one conversion at a time
    const busy = await post(app.port, AS2_SWF);
    expect(busy.status).toBe(409);
    expect(busy.json.message).toMatch(/already running/);

    const s = await readSse(app.port, jobId);
    expect(s.status).toBe(200);
    expect(s.headers['content-type']).toMatch(/text\/event-stream/);
    expect(s.headers['access-control-allow-origin']).toBeUndefined();
    // the key never reaches the page, in any form
    expect(s.raw).not.toContain(FAKE_KEY);
    expect(s.raw).not.toContain(OTHER_KEY);
    expect(s.raw).toContain('[REDACTED]');

    const stages = s.events.filter((e) => e.event === 'stage').map((e) => `${e.data.stage}:${e.data.status}`);
    expect(stages).toEqual(['extract:start', 'extract:ok', 'analyzer:start', 'analyzer:ok', 'report:ok']);
    expect(s.events.find((e) => e.event === 'stage' && e.data.stage === 'analyzer' && e.data.status === 'ok').data.detail).toBe('detail with [REDACTED]');
    const logs = s.events.filter((e) => e.event === 'log').map((e) => e.data);
    expect(logs).toContainEqual({ stream: 'stdout', line: 'key in stdout: [REDACTED]' });
    expect(logs.find((l) => l.stream === 'stderr').line).toBe('key in stderr: [REDACTED] and quoted "[REDACTED]"');
    // malformed / unknown-stage progress lines are relayed as plain log lines
    expect(logs.map((l) => l.line)).toContain('@@progress {this is not json');
    expect(logs.some((l) => l.line.includes('notAStage'))).toBe(true);

    const done = s.events.at(-1);
    expect(done.event).toBe('done');
    const d = done.data;
    expect(d).toMatchObject({
      exitCode: 1, outcome: 'failed', fileName: 'my movie.swf', sha256: sha,
      provider: 'anthropic', model: 'replay-fixture', providerKind: 'local-test-server',
      llm: { liveCalls: 3, cachedCalls: 1, liveInputTokens: 1200, liveOutputTokens: 3400 },
      repairs: 1, loadCheck: { finalOk: true, attempts: 2 },
      verification: { status: 'FAIL' },
      distanceHeadline: 'matched the original on 1, differed on 1. It is NOT equivalent',
      urls: { build: `/runs/${sha.slice(0, 16)}/build/index.html`, report: `/runs/${sha.slice(0, 16)}/report.html` },
    });
    expect(d.failure).toEqual({ stage: 'verify', reason: 'verifier crashed with key [REDACTED]' });
    expect(d.verification.scenarios.map((x) => x.status)).toEqual(['PASS', 'FAIL']);
    for (const u of [d.urls.build, d.urls.report, d.urls.build.replace('index.html', 'src/main.js')]) {
      const g = await request(app.port, { path: u });
      expect(g.status, u).toBe(200);
      expect(g.headers['access-control-allow-origin']).toBe('*');
    }

    // a late subscriber gets the full replay; one that has everything gets 204
    const again = await readSse(app.port, jobId);
    expect(again.events.map((e) => e.id)).toEqual(s.events.map((e) => e.id));
    const caughtUp = await readSse(app.port, jobId, { 'Last-Event-ID': String(done.id) });
    expect(caughtUp.status).toBe(204);
    // not busy any more
    const next = await post(app.port, Buffer.from('nope'));
    expect(next.status).toBe(400);
  });

  it('passes --scenarios scenarios/lunar-lander only when the upload IS the harness file', async () => {
    const root = makeRoot('harness');
    const harness = swf([tag(12, [0]), tag(1), tag(1)]);
    fs.mkdirSync(path.join(root, 'local-samples'), { recursive: true });
    fs.writeFileSync(path.join(root, 'local-samples', 'lunar-lander.swf'), harness);
    fs.mkdirSync(path.join(root, 'scenarios', 'lunar-lander'), { recursive: true });
    const h = await startServer({ port: 0, repoRoot: root, env: testEnv({ FAKE_DELAY_MS: '0' }), maxBytes: MAX, spawnConvert: fakeSpawn });
    try {
      const other = await post(h.port, AS2_SWF);
      expect(other.json.verifyExpected).toBe(false);
      expect(lastArgs).not.toContain('--scenarios');
      await readSse(h.port, other.json.jobId);
      const same = await post(h.port, harness);
      expect(same.status).toBe(202);
      expect(same.json.verifyExpected).toBe(true);
      expect(lastArgs).toEqual(['convert', `uploads/${sha256(harness)}.swf`, '--progress-jsonl', '--scenarios', 'scenarios/lunar-lander']);
      await readSse(h.port, same.json.jobId);
    } finally {
      await h.close();
    }
  });

  it('a converter that cannot start still ends the stream with a done event', async () => {
    const root = makeRoot('nospawn');
    const h = await startServer({
      port: 0, repoRoot: root, env: testEnv(), maxBytes: MAX,
      spawnConvert: ({ repoRoot, env }) => spawn(path.join(tmp, 'does-not-exist.exe'), [], { cwd: repoRoot, env }),
    });
    try {
      const r = await post(h.port, AS2_SWF);
      expect(r.status).toBe(202);
      const s = await readSse(h.port, r.json.jobId);
      const done = s.events.at(-1);
      expect(done.event).toBe('done');
      expect(done.data.outcome).toBe('unknown');
      expect(done.data.failure.stage).toBe('app');
      expect(done.data.urls).toEqual({ build: null, report: null, scorm: null });
    } finally {
      await h.close();
    }
  });
});

describe('GET /api/runs/<sha16>/scorm.zip', () => {
  const SHA16_EXT = '0123456789abcdef';
  beforeAll(() => {
    const b = path.join(tmp, 'main', 'work', 'convert', SHA16_EXT, 'build');
    fs.mkdirSync(b, { recursive: true });
    fs.writeFileSync(path.join(b, 'index.html'), '<!doctype html><script>fetch("../outside.json")</script>');
  });
  it('returns a SCORM zip for a self-contained build, as a download, without CORS', async () => {
    const r = await request(app.port, { path: `/api/runs/${SHA16}/scorm.zip` });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    expect(r.headers['content-disposition']).toContain(`reanimator-${SHA16}-scorm12.zip`);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    expect(r.body.startsWith('PK')).toBe(true);
    expect(r.body).toContain('imsmanifest.xml');
  });
  it('refuses with 409 when the build references files outside the package', async () => {
    const r = await request(app.port, { path: `/api/runs/${SHA16_EXT}/scorm.zip` });
    expect(r.status).toBe(409);
    expect(r.json.message).toContain('outside the package');
  });
  it('404 for unknown or malformed run ids, 405 for POST', async () => {
    expect((await request(app.port, { path: '/api/runs/ffffffffffffffff/scorm.zip' })).status).toBe(404);
    expect((await request(app.port, { path: '/api/runs/../scorm.zip' })).status).toBe(404);
    expect((await request(app.port, { path: '/api/runs/ABCDEF0123456789/scorm.zip' })).status).toBe(404);
    const p = await request(app.port, { method: 'POST', path: `/api/runs/${SHA16}/scorm.zip`, headers: { Origin: originFor(app.port) } });
    expect(p.status).toBe(405);
  });
});