// Local upload app (`npm run app`): a small HTTP server on 127.0.0.1 that
// takes a .swf, checks it with validateSwf, saves it under uploads/, runs the
// EXISTING CLI (`node bin/reanimator.mjs convert ... --progress-jsonl`) and
// relays its progress to the page over Server-Sent Events. It adds no
// pipeline logic of its own.
//
// Security model (this is a localhost tool that spends the user's API key):
//   - binds 127.0.0.1 only; Host header must be 127.0.0.1:<port> or
//     localhost:<port> (blocks DNS rebinding)
//   - every non-GET request needs Origin http://127.0.0.1:<port> or
//     http://localhost:<port> (blocks other pages in the browser, and the
//     sandboxed generated build, whose origin is opaque: Origin: null)
//   - no CORS headers on /api; `Access-Control-Allow-Origin: *` only on the
//     /runs/ static files, which the opaque-origin sandboxed iframe needs
//   - generated builds are LLM-written, untrusted code: they are served with
//     `Content-Security-Policy: sandbox allow-scripts` and shown in
//     <iframe sandbox="allow-scripts"> (never allow-same-origin)
//   - the value of every env var whose name contains API_KEY is scrubbed from
//     every line before it is sent to the page; nothing is logged to disk
import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MAX_SWF_BYTES, validateSwf, type SwfValidationCode } from '../pipeline/swf-validate.js';
import type { RunRecord, StageName } from '../pipeline/types.js';
import { buildScormPackage } from '../export/scorm.js';

export const DEFAULT_APP_PORT = 8790;

export interface SpawnConvertArgs {
    repoRoot: string;
    /** CLI arguments after the script, e.g. ['convert', 'uploads/<sha>.swf', '--progress-jsonl'] */
    args: string[];
    env: NodeJS.ProcessEnv;
}

export interface StartServerOptions {
    /** 0 = pick a free port (tests). Default DEFAULT_APP_PORT. */
    port?: number;
    /** Repo checkout: uploads/ and work/convert/ live here; the CLI runs with this cwd. */
    repoRoot: string;
    /** Env passed to the converter and used to find secrets to scrub. Default process.env. */
    env?: NodeJS.ProcessEnv;
    /** Upload size limit in bytes. Default 20 MB. */
    maxBytes?: number;
    /** Injectable for tests; default runs `process.execPath bin/reanimator.mjs <args>`. */
    spawnConvert?: (a: SpawnConvertArgs) => ChildProcess;
}

export interface RunningServer {
    server: http.Server;
    port: number;
    url: string;
    close(): Promise<void>;
}

const STAGES: readonly StageName[] = ['extract', 'analyzer', 'rewriter', 'loadCheck', 'verify', 'report'];
const HARNESS_SWF_REL = path.join('local-samples', 'lunar-lander.swf');
const HARNESS_SCENARIOS_REL = 'scenarios/lunar-lander';
const MAX_LOG_EVENTS = 5000;
const MAX_LINE_CHARS = 8000;
const MAX_JOBS_KEPT = 20;

const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.wasm': 'application/wasm',
};

const VALIDATION_STATUS: Record<SwfValidationCode, number> = {
    'too-large': 413,
    'not-swf': 400,
    truncated: 400,
    malformed: 400,
    'unsupported-compression': 415,
    as3: 422,
};

const PAGE_PATH = fileURLToPath(new URL('./public/index.html', import.meta.url));

interface SseEvent { id: number; event: string; data: string }
interface Job {
    id: string;
    sha256: string;
    sha16: string;
    fileName: string;
    startedMs: number;
    verifyExpected: boolean;
    events: SseEvent[];
    nextId: number;
    droppedLogLines: number;
    logEvents: number;
    clients: Set<http.ServerResponse>;
    done: boolean;
    child: ChildProcess | null;
    secrets: string[];
}

/** Values (and their JSON-escaped forms) of env vars whose NAME contains API_KEY. */
export function secretValues(env: NodeJS.ProcessEnv): string[] {
    const out = new Set<string>();
    for (const [k, v] of Object.entries(env)) {
        if (!k.toUpperCase().includes('API_KEY') || typeof v !== 'string' || v.length < 8) continue;
        out.add(v);
        const escaped = JSON.stringify(v).slice(1, -1);
        if (escaped !== v) out.add(escaped);
    }
    return [...out].sort((a, b) => b.length - a.length);
}

export function scrub(text: string, secrets: string[]): string {
    let t = text;
    for (const s of secrets) if (t.includes(s)) t = t.split(s).join('[REDACTED]');
    return t;
}

function scrubDeep<T>(v: T, secrets: string[]): T {
    if (typeof v === 'string') return scrub(v, secrets) as T;
    if (Array.isArray(v)) return v.map((x) => scrubDeep(x, secrets)) as T;
    if (v && typeof v === 'object') {
        const o: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v)) o[k] = scrubDeep(x, secrets);
        return o as T;
    }
    return v;
}

function defaultSpawnConvert({ repoRoot, args, env }: SpawnConvertArgs): ChildProcess {
    return spawn(process.execPath, [path.join('bin', 'reanimator.mjs'), ...args], {
        cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
}

function sha256Hex(b: Uint8Array): string {
    return createHash('sha256').update(b).digest('hex');
}

function cleanFileName(raw: string | string[] | undefined): string {
    let s = Array.isArray(raw) ? raw[0] : raw ?? '';
    try { s = decodeURIComponent(s); } catch { /* keep raw */ }
    // display only: strip control characters and keep it short
    s = s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
    return s || 'upload.swf';
}

function onLines(stream: NodeJS.ReadableStream | null, cb: (line: string) => void, onEnd: () => void): void {
    if (!stream) { onEnd(); return; }
    let buf = '';
    (stream as NodeJS.ReadableStream & { setEncoding(e: string): void }).setEncoding('utf8');
    stream.on('data', (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
            cb(buf.slice(0, i).replace(/\r$/, ''));
            buf = buf.slice(i + 1);
        }
        if (buf.length > MAX_LINE_CHARS) { cb(buf); buf = ''; }
    });
    stream.on('end', () => { if (buf) cb(buf.replace(/\r$/, '')); buf = ''; onEnd(); });
    stream.on('error', () => onEnd());
}

export async function startServer(opts: StartServerOptions): Promise<RunningServer> {
    const repoRoot = path.resolve(opts.repoRoot);
    const env = opts.env ?? process.env;
    const maxBytes = opts.maxBytes ?? DEFAULT_MAX_SWF_BYTES;
    const spawnConvert = opts.spawnConvert ?? defaultSpawnConvert;
    const page = readFileSync(PAGE_PATH);
    const jobs = new Map<string, Job>();
    let running: Job | null = null;
    let port = 0;

    const allowedHosts = () => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    const allowedOrigins = () => new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

    const securityHeaders = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
    const sendJson = (res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
        if (res.headersSent) { res.end(); return; }
        const text = JSON.stringify(body);
        res.writeHead(status, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), ...extra });
        res.end(text);
    };
    const sendError = (res: http.ServerResponse, status: number, error: string, message: string, extra: Record<string, string> = {}) =>
        sendJson(res, status, { error, message }, extra);

    // ---- SSE job events -------------------------------------------------------
    const writeEvent = (res: http.ServerResponse, e: SseEvent) => { res.write(`id: ${e.id}\nevent: ${e.event}\ndata: ${e.data}\n\n`); };
    const emit = (job: Job, event: string, payload: unknown) => {
        if (event === 'log') {
            if (job.logEvents >= MAX_LOG_EVENTS) { job.droppedLogLines++; return; }
            job.logEvents++;
        }
        // scrub string values first, then the serialized form (JSON-escaped variants)
        const data = scrub(JSON.stringify(scrubDeep(payload, job.secrets)), job.secrets);
        const e: SseEvent = { id: job.nextId++, event, data };
        job.events.push(e);
        for (const c of job.clients) writeEvent(c, e);
    };

    const buildSummary = async (job: Job, exitCode: number | null, signal: string | null, spawnError: string | null) => {
        const runDir = path.join(repoRoot, 'work', 'convert', job.sha16);
        let rec: RunRecord | null = null;
        let note: string | null = null;
        try {
            const r = JSON.parse(await readFile(path.join(runDir, 'run-record.json'), 'utf8')) as RunRecord;
            if (Number.isFinite(Date.parse(r.startedAt)) && Date.parse(r.startedAt) >= job.startedMs - 5000) rec = r;
            else note = 'the run-record.json on disk is from an earlier run; this run did not write one';
        } catch {
            note = 'this run did not write a run-record.json';
        }
        const has = (rel: string) => existsSync(path.join(runDir, rel));
        const repairs = rec?.loadCheck ? rec.loadCheck.attempts.filter((a) => a.attempt > 1).length : 0;
        const lastAttempt = rec?.loadCheck?.attempts.at(-1);
        const t = rec?.llm?.totals;
        return {
            exitCode, signal,
            fileName: job.fileName,
            sha256: job.sha256,
            outcome: rec?.outcome ?? 'unknown',
            failure: rec?.failure ?? (spawnError ? { stage: 'app', reason: spawnError } : rec ? null : { stage: 'app', reason: `the converter exited (code ${exitCode ?? 'none'}${signal ? `, signal ${signal}` : ''}) and ${note}` }),
            note,
            provider: rec?.config.provider ?? null,
            model: rec?.config.model ?? null,
            providerKind: rec?.config.providerKind ?? null,
            baseUrlHost: rec?.config.baseUrlHost ?? null,
            llm: t ? {
                liveCalls: t.liveCalls, cachedCalls: t.cachedCalls,
                liveInputTokens: t.liveInputTokens, liveOutputTokens: t.liveOutputTokens,
                savedInputTokens: t.savedInputTokens, savedOutputTokens: t.savedOutputTokens,
                estimatedCostUsd: t.estimatedCostUsd,
            } : null,
            repairs,
            loadCheck: rec?.loadCheck ? {
                finalOk: rec.loadCheck.finalOk,
                attempts: rec.loadCheck.attempts.length,
                lastErrors: (lastAttempt?.errors ?? []).slice(0, 5),
            } : null,
            verification: rec?.verification ? {
                status: rec.verification.status,
                reason: rec.verification.reason,
                scenarios: rec.verification.scenarios.map((s) => ({ scenarioId: s.scenarioId, status: s.status, notes: s.notes })),
            } : null,
            distanceHeadline: rec?.distance?.headline ?? null,
            honestyNotes: rec?.honestyNotes ?? [],
            stages: rec?.stages ?? [],
            urls: {
                build: rec?.rewriter && has(path.join('build', 'index.html')) ? `/runs/${job.sha16}/build/index.html` : null,
                report: rec && has('report.html') ? `/runs/${job.sha16}/report.html` : null,
                scorm: rec?.rewriter && has(path.join('build', 'index.html')) ? `/api/runs/${job.sha16}/scorm.zip` : null,
            },
        };
    };

    const startJob = (sha: string, fileName: string, extraArgs: string[], verifyExpected: boolean): Job => {
        const job: Job = {
            id: randomUUID(), sha256: sha, sha16: sha.slice(0, 16), fileName, startedMs: Date.now(), verifyExpected,
            events: [], nextId: 1, droppedLogLines: 0, logEvents: 0, clients: new Set(), done: false, child: null,
            secrets: secretValues(env),
        };
        jobs.set(job.id, job);
        while (jobs.size > MAX_JOBS_KEPT) {
            const oldest = [...jobs.values()].find((j) => j.done);
            if (!oldest) break;
            jobs.delete(oldest.id);
        }
        running = job;
        const args = ['convert', `uploads/${sha}.swf`, '--progress-jsonl', ...extraArgs];
        emit(job, 'start', { jobId: job.id, fileName, sha256: sha, verifyExpected });

        let finished = false;
        let open = 2;
        let exitCode: number | null = null;
        let exitSignal: string | null = null;
        let exited = false;
        const finish = async (spawnError: string | null) => {
            if (finished) return;
            finished = true;
            if (job.droppedLogLines) emit(job, 'log', { stream: 'app', line: `(${job.droppedLogLines} further log lines were not relayed)` });
            let summary: unknown;
            try { summary = await buildSummary(job, exitCode, exitSignal, spawnError); }
            catch (e) { summary = { outcome: 'unknown', failure: { stage: 'app', reason: `could not read the run result: ${e instanceof Error ? e.message : String(e)}` } }; }
            emit(job, 'done', summary);
            job.done = true;
            job.child = null;
            if (running === job) running = null;
            for (const c of job.clients) c.end();
            job.clients.clear();
        };
        const maybeFinish = () => { if (exited && open === 0) void finish(null); };

        let child: ChildProcess;
        try {
            child = spawnConvert({ repoRoot, args, env });
        } catch (e) {
            void finish(`could not start the converter: ${e instanceof Error ? e.message : String(e)}`);
            return job;
        }
        job.child = child;
        child.on('error', (e) => void finish(`could not start the converter: ${e.message}`));
        child.on('exit', (code, signal) => { exited = true; exitCode = code; exitSignal = signal; maybeFinish(); });
        const handleLine = (stream: 'stdout' | 'stderr') => (line: string) => {
            if (stream === 'stdout' && line.startsWith('@@progress ')) {
                try {
                    const p = JSON.parse(line.slice('@@progress '.length)) as { stage?: unknown; status?: unknown; detail?: unknown };
                    if (typeof p.stage === 'string' && (STAGES as readonly string[]).includes(p.stage) && typeof p.status === 'string') {
                        emit(job, 'stage', { stage: p.stage, status: p.status, detail: typeof p.detail === 'string' ? p.detail : '' });
                        return;
                    }
                } catch { /* fall through: relay as a plain log line */ }
            }
            emit(job, 'log', { stream, line: line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}...` : line });
        };
        const streamEnded = () => { open--; maybeFinish(); };
        onLines(child.stdout, handleLine('stdout'), streamEnded);
        onLines(child.stderr, handleLine('stderr'), streamEnded);
        return job;
    };

    const handleEvents = (req: http.IncomingMessage, res: http.ServerResponse, id: string) => {
        const job = jobs.get(id);
        if (!job) return sendError(res, 404, 'no-such-job', 'Unknown job id.');
        const lastRaw = req.headers['last-event-id'];
        const lastId = Number(Array.isArray(lastRaw) ? lastRaw[0] : lastRaw) || 0;
        const lastSent = job.events.at(-1)?.id ?? 0;
        // 204 tells EventSource to stop reconnecting once it has everything
        if (job.done && lastId >= lastSent) { res.writeHead(204, securityHeaders); res.end(); return; }
        res.writeHead(200, {
            ...securityHeaders,
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-store',
            Connection: 'keep-alive',
        });
        res.write('retry: 3000\n\n');
        for (const e of job.events) if (e.id > lastId) writeEvent(res, e);
        if (job.done) { res.end(); return; }
        job.clients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 15000);
        res.on('close', () => { clearInterval(ping); job.clients.delete(res); });
    };

    // ---- POST /api/convert ----------------------------------------------------
    const handleConvert = (req: http.IncomingMessage, res: http.ServerResponse) => {
        const busyMsg = 'A conversion is already running. Wait for it to finish, then try again.';
        if (running) return sendError(res, 409, 'busy', busyMsg);
        const ctype = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        if (ctype !== 'application/octet-stream') {
            return sendError(res, 415, 'bad-content-type', 'Send the raw .swf bytes with Content-Type: application/octet-stream.');
        }
        const tooBig = `The file is larger than the ${(maxBytes / (1024 * 1024)).toFixed(1)} MB limit.`;
        const declared = Number(req.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
            sendError(res, 413, 'too-large', tooBig, { Connection: 'close' });
            req.resume();
            return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let rejected = false;
        req.on('data', (c: Buffer) => {
            if (rejected) return;
            size += c.length;
            if (size > maxBytes) {
                rejected = true;
                chunks.length = 0;
                sendError(res, 413, 'too-large', tooBig, { Connection: 'close' });
                // keep draining briefly so the client can read the 413, then cut it off
                setTimeout(() => req.destroy(), 2000).unref();
                return;
            }
            chunks.push(c);
        });
        req.on('error', () => { /* client went away */ });
        req.on('end', () => {
            if (rejected) return;
            void (async () => {
                const body = Buffer.concat(chunks, size);
                const v = validateSwf(body, { maxBytes });
                if (!v.ok) return sendError(res, VALIDATION_STATUS[v.code], v.code, v.message);
                if (running) return sendError(res, 409, 'busy', busyMsg);
                const sha = sha256Hex(body);
                const uploads = path.join(repoRoot, 'uploads');
                await mkdir(uploads, { recursive: true });
                await writeFile(path.join(uploads, `${sha}.swf`), body);
                // The CLI picks scenarios from the input's basename, which is the
                // sha here; point it at the lunar-lander scenarios only when the
                // upload IS the harness file (the verifier checks the hash again).
                let verifyExpected = false;
                const extra: string[] = [];
                const harness = path.join(repoRoot, HARNESS_SWF_REL);
                if (existsSync(harness) && existsSync(path.join(repoRoot, HARNESS_SCENARIOS_REL)) && sha256Hex(await readFile(harness)) === sha) {
                    verifyExpected = true;
                    extra.push('--scenarios', HARNESS_SCENARIOS_REL);
                }
                const job = startJob(sha, cleanFileName(req.headers['x-filename']), extra, verifyExpected);
                sendJson(res, 202, {
                    jobId: job.id, sha16: job.sha16, fileName: job.fileName, verifyExpected,
                    swf: { version: v.version, compression: v.compression, frameRate: v.frameRate, frameCount: v.frameCount, width: v.width, height: v.height },
                });
            })().catch((e) => sendError(res, 500, 'internal', `Could not start the conversion: ${e instanceof Error ? e.message : String(e)}`));
        });
    };

    // ---- GET /runs/<sha16>/(build/... | report.html) --------------------------
    const handleRuns = async (res: http.ServerResponse, rawPath: string) => {
        const notFound = () => sendError(res, 404, 'not-found', 'Not found.');
        const parts = rawPath.slice('/runs/'.length).split('/');
        const sha16 = parts.shift() ?? '';
        if (!/^[0-9a-f]{16}$/.test(sha16)) return notFound();
        let segs: string[];
        try { segs = parts.map((p) => decodeURIComponent(p)); } catch { return sendError(res, 400, 'bad-path', 'Bad path encoding.'); }
        if (segs.some((s) => s === '.' || s === '..' || /[\\/\u0000:]/.test(s))) return notFound();
        if (segs.length && segs[segs.length - 1] === '') segs[segs.length - 1] = 'index.html';
        // only the generated build and the report are exposed
        const isReport = segs.length === 1 && segs[0] === 'report.html';
        const isBuild = segs[0] === 'build' && segs.length >= 2;
        if (!isReport && !isBuild) return notFound();
        const runDir = path.join(repoRoot, 'work', 'convert', sha16);
        let file = path.resolve(runDir, ...segs);
        if (!file.startsWith(runDir + path.sep)) return notFound();
        let real: string;
        let realDir: string;
        try {
            realDir = await realpath(runDir);
            real = await realpath(file);
            let st = await stat(real);
            if (st.isDirectory()) { file = path.join(real, 'index.html'); real = await realpath(file); st = await stat(real); }
            if (!st.isFile() || !real.startsWith(realDir + path.sep)) return notFound();
            const type = MIME[path.extname(real).toLowerCase()] ?? 'application/octet-stream';
            const headers: Record<string, string | number> = {
                ...securityHeaders,
                'Content-Type': type,
                'Content-Length': st.size,
                'Access-Control-Allow-Origin': '*',
            };
            // even if opened top-level, the document gets an opaque origin
            if (type.startsWith('text/html') || type.startsWith('image/svg')) headers['Content-Security-Policy'] = isReport ? 'sandbox' : 'sandbox allow-scripts';
            res.writeHead(200, headers);
            createReadStream(real).on('error', () => res.destroy()).pipe(res);
        } catch {
            return notFound();
        }
    };

    // ---- GET /api/runs/<sha16>/scorm.zip: package the generated build (no pipeline logic) ----
    const handleScorm = (res: http.ServerResponse, sha16: string) => {
        const buildDir = path.join(repoRoot, 'work', 'convert', sha16, 'build');
        if (!existsSync(path.join(buildDir, 'index.html'))) return sendError(res, 404, 'not-found', 'No generated build for this run.');
        let pkg;
        try { pkg = buildScormPackage({ buildDir, title: `Reanimator build ${sha16}` }); }
        catch (e) { return sendError(res, 422, 'scorm', `Could not package this build: ${e instanceof Error ? e.message : String(e)}`); }
        const leaving = pkg.issues.filter((i) => i.leavesPackage);
        if (leaving.length) {
            return sendError(res, 409, 'scorm-external', `The build references ${leaving.length} file(s) outside the package, so it would not run offline in an LMS: ${leaving.slice(0, 5).map((i) => `${i.file}:${i.line} ${i.ref}`).join('; ')}`);
        }
        res.writeHead(200, {
            ...securityHeaders,
            'Content-Type': 'application/zip',
            'Content-Length': pkg.zip.length,
            'Content-Disposition': `attachment; filename="reanimator-${sha16}-scorm12.zip"`,
        });
        res.end(pkg.zip);
    };

    const servePage = (res: http.ServerResponse) => {
        res.writeHead(200, {
            ...securityHeaders,
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': page.length,
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        });
        res.end(page);
    };

    const server = http.createServer((req, res) => {
        try {
            const host = String(req.headers.host ?? '').toLowerCase();
            if (!allowedHosts().has(host)) return sendError(res, 403, 'forbidden-host', 'Requests must be addressed to 127.0.0.1 or localhost on this port.');
            if (req.method !== 'GET' && !allowedOrigins().has(String(req.headers.origin ?? ''))) {
                return sendError(res, 403, 'forbidden-origin', 'This request must come from the Reanimator app page itself.');
            }
            const rawPath = (req.url ?? '/').split('?')[0];
            if (rawPath === '/' || rawPath === '/index.html') {
                if (req.method !== 'GET') return sendError(res, 405, 'method', 'Method not allowed.', { Allow: 'GET' });
                return servePage(res);
            }
            if (rawPath.startsWith('/runs/')) {
                if (req.method !== 'GET') return sendError(res, 405, 'method', 'Method not allowed.', { Allow: 'GET' });
                void handleRuns(res, rawPath);
                return;
            }
            if (rawPath === '/api/convert') {
                if (req.method !== 'POST') return sendError(res, 405, 'method', 'Method not allowed.', { Allow: 'POST' });
                return handleConvert(req, res);
            }
            const sm = /^\/api\/runs\/([0-9a-f]{16})\/scorm\.zip$/.exec(rawPath);
            if (sm) {
                if (req.method !== 'GET') return sendError(res, 405, 'method', 'Method not allowed.', { Allow: 'GET' });
                return handleScorm(res, sm[1]);
            }
            const m = /^\/api\/jobs\/([0-9a-f-]{36})\/events$/.exec(rawPath);
            if (m) {
                if (req.method !== 'GET') return sendError(res, 405, 'method', 'Method not allowed.', { Allow: 'GET' });
                return handleEvents(req, res, m[1]);
            }
            return sendError(res, 404, 'not-found', 'Not found.');
        } catch (e) {
            return sendError(res, 500, 'internal', e instanceof Error ? e.message : 'internal error');
        }
    });

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(opts.port ?? DEFAULT_APP_PORT, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;

    return {
        server,
        port,
        url: `http://127.0.0.1:${port}/`,
        close: () => new Promise<void>((resolve) => {
            for (const j of jobs.values()) {
                if (j.child && j.child.exitCode === null) j.child.kill();
                for (const c of j.clients) c.end();
            }
            server.close(() => resolve());
            server.closeAllConnections();
        }),
    };
}

/** Entry point for bin/reanimator-app.mjs. */
export async function main(repoRoot: string): Promise<void> {
    const raw = process.env.REANIMATOR_APP_PORT?.trim();
    const port = raw ? Number(raw) : DEFAULT_APP_PORT;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        console.error(`REANIMATOR_APP_PORT must be an integer between 1 and 65535 (got "${raw}")`);
        process.exit(2);
    }
    let app: RunningServer;
    try {
        app = await startServer({ port, repoRoot });
    } catch (e) {
        const code = (e as { code?: string }).code;
        console.error(code === 'EADDRINUSE'
            ? `Port ${port} on 127.0.0.1 is already in use. Set REANIMATOR_APP_PORT to another port.`
            : `Could not start the app: ${e instanceof Error ? e.message : String(e)}`);
        process.exit(1);
    }
    console.log(`Reanimator app on ${app.url} (127.0.0.1 only). Ctrl+C to stop.`);
    console.log('Verification only works for lunar-lander.swf; other files are converted but NOT verified.');
    const stop = () => { void app.close().then(() => process.exit(0)); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
}
