// Builds static demo pages for conversions made by `reanimator convert` with a real model.
//
//   node src/demo/build-run-pages.mjs
//
// Reads the gitignored run directories under work/ (run-record.json, report.html, build/),
// copies the generated build UNCHANGED into web/runs/<slug>/build/, and writes one page per
// conversion plus web/runs/index.html. Every number on the pages is read from the run record.
// No .swf is copied. Only ActionScript extracted from the MIT-licensed swf-rs test files is
// copied (as source/), with that project's license; Lunar Lander source is not copied.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'tsx/esm/api';

register();
const { validateSwf } = await import('../pipeline/swf-validate.ts');

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(REPO, 'web', 'runs');
const SWFRS_DIR = path.join(REPO, 'local-samples', 'swf-rs');
const SWFRS_URL = 'https://github.com/Herschel/swf-rs/tree/1f85a779acc001ade1faad72b45e3fbe6e97a3ca/tests/swfs';

/** Conversions to publish. handChecked = what was observed by hand in Chromium (not automated). */
const RUNS = [
    {
        slug: 'lunar-lander',
        runDir: 'work/convert-live/bfcc79493c0c7d18',
        title: "PhET Lunar Lander",
        origin: 'swf-phet',
        // The generated main.js calls fetch('../strings.json'), which resolves against the PAGE
        // url (build/index.html), i.e. one level ABOVE build/. The headless load check served the
        // build at the server root, where '../' is clamped to '/', so it did not catch this.
        // To keep the code unchanged and still playable here, the same strings.json is also
        // placed one level up. The page says so.
        copyStringsUp: true,
        handChecked: [
            'Opened in Chromium: the lander falls from 50 m; after about 4 s it is at 37 m with vY = -6.5 m/s, which matches lunar gravity (1.62 m/s² × 4 s).',
            'Graphics are primitive: a triangle for the lander, a line for the ground and one landing zone. The readouts on the left overlap the attitude circle and the Sound checkbox.',
            "Bug the load check missed: the code loads its strings with fetch('../strings.json'), which only works when the build sits at a server root. See the note above the game. This led to a stricter load check; see the follow-up run.",
        ],
        followUp: { slug: 'lunar-lander-strict', text: 'Follow-up: after this bug, the load check was changed to serve builds below the server root. The same conversion, re-run with the stricter check, no longer passes.' },
    },
    {
        slug: 'lunar-lander-strict',
        runDir: 'work/convert-live2/bfcc79493c0c7d18',
        title: 'PhET Lunar Lander, re-run with the stricter load check',
        origin: 'swf-phet',
        showBuild: false,
        intro: 'Same input, same model and the same cached Analyzer and Rewriter responses as the first run. The only change is the load check: it now serves the build below the server root, so the fetch(\'../strings.json\') bug fails instead of passing silently. Two new repair calls were made. Neither fixed the build: the first introduced a duplicate declaration, the second brought back the 404. The pipeline stopped there and did not verify it. Shown because a failed run is part of the evidence.',
        handChecked: [],
    },
    {
        slug: 'swfrs-doaction',
        runDir: 'work/convert-swfrs/d2ae8f727248ba16',
        title: 'swf-rs test: DoAction-CS6.swf',
        origin: 'swf-rs',
        handChecked: ['Opened in Chromium: the page logs "Testing!" once to the browser console, the same as the original trace("Testing!"). Open the console (F12) to see it.'],
    },
    {
        slug: 'swfrs-clipactions',
        runDir: 'work/convert-swfrs/2e94c1fe1f2e43ab',
        title: 'swf-rs test: PlaceObject2-ClipActions-CS6.swf',
        origin: 'swf-rs',
        handChecked: [
            'Opened in Chromium: "C" is appended on every frame (onClipEvent(enterFrame)), and pressing the "c" key appends "B" (on(keyPress "c")).',
            'One mouse click on the blue clip appended "A" twice, once on press and once on release, because the handler is on(release, press). That is what the source asks for; it was not compared against the original in a Flash player.',
            'The first repair replaced strings.json with a strings.js module, so this build cannot be translated with `reanimator localize`.',
        ],
    },
    {
        slug: 'swfrs-clipactions-clean-clone',
        runDir: 'work/convert-judge/2e94c1fe1f2e43ab',
        title: 'swf-rs test: PlaceObject2-ClipActions-CS6.swf, second run from a fresh clone',
        origin: 'swf-rs',
        intro: 'Run by following the README "Try it yourself" steps on a fresh clone (git clone, npm ci, npm run setup, then convert) with a new cache, so every model call was live. Same model as the first run, different code: this time the first build loaded without any repair.',
        handChecked: [
            'Opened in Chromium (console lines counted): "[trace] C" on every frame; a click on the clip added two "[trace] A" lines (press and release); the "c" key added one "[trace] B". Same behaviour as the first run.',
            'Unlike the first run, the trace goes only to the browser console (F12), not to the page. The clip is labelled "position/size unknown", because the model was not given the clip geometry, and the help box partly covers it.',
        ],
    },
];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rel = (p) => path.relative(REPO, p).replace(/\\/g, '/');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const num = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : '-');
const secs = (ms) => (typeof ms === 'number' ? `${(ms / 1000).toFixed(1)} s` : '-');

const CSS = `
body { font-family: system-ui, sans-serif; max-width: 1000px; margin: 24px auto; padding: 0 16px; color: #1a1a1a; line-height: 1.5; }
h1 { font-size: 1.6em; margin: 0 0 6px; } h2 { font-size: 1.2em; margin: 26px 0 8px; }
code, pre { background: #f0f0f0; border-radius: 3px; } code { padding: 1px 5px; } pre { padding: 10px; overflow-x: auto; font-size: 0.9em; }
table { border-collapse: collapse; width: 100%; font-size: 0.92em; margin: 6px 0 12px; display: block; overflow-x: auto; }
code { overflow-wrap: anywhere; } iframe { max-width: 100%; }
th, td { border: 1px solid #ddd; padding: 5px 8px; text-align: left; vertical-align: top; } th { background: #f4f4f4; }
.banner { padding: 10px 14px; border-radius: 4px; margin: 12px 0; border-left: 6px solid #999; background: #f7f7f7; }
.banner.bad { border-left-color: #b31d1d; background: #fdf1f1; } .banner.warn { border-left-color: #b26b00; background: #fff6e8; }
.banner.ok { border-left-color: #1a7f37; background: #eef8f0; }
.PASS { color: #1a7f37; font-weight: 600; } .FAIL, .failed { color: #b31d1d; font-weight: 600; } .SKIPPED, .skipped { color: #777; }
iframe.game { width: 100%; height: 640px; border: 1px solid #ccc; border-radius: 4px; background: #000; }
iframe.small { height: 520px; background: #fff; }
.muted { color: #555; font-size: 0.9em; } nav { margin-bottom: 14px; font-size: 0.95em; }
details { margin: 8px 0; } summary { cursor: pointer; font-weight: 600; }
`;

const page = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} - Reanimator</title><style>${CSS}</style></head>
<body>
${body}
</body></html>
`;

function attributionFor(origin) {
    if (origin === 'swf-phet') {
        return `<p class="muted"><strong>Attribution.</strong> The input is PhET Interactive Simulations' <em>Lunar Lander</em>
 (University of Colorado Boulder, <a href="https://phet.colorado.edu">phet.colorado.edu</a>), licensed CC BY 3.0. This generated build is a
 model-written derivative of it (modified: rewritten from ActionScript into JavaScript by an LLM, with the assumptions listed below).
 The original .swf is not included in this repository. See <a href="../../../NOTICE.md">NOTICE.md</a>.</p>`;
    }
    return `<p class="muted"><strong>Attribution.</strong> The input is a test file from
 <a href="${SWFRS_URL}">swf-rs</a> (MIT/Apache-2.0). The extracted ActionScript shown above is copied from it under the MIT license
 (<a href="source/LICENSE-MIT.txt">license text</a>). The .swf itself is not included in this repository.</p>`;
}

function stringsNote(run) {
    if (!run.copyStringsUp) return '';
    return `<div class="banner warn"><strong>Note on this build:</strong> its <code>main.js</code> loads <code>fetch('../strings.json')</code>.
 That path resolves one folder above the page, so the build only works at a server root. The pipeline's headless load check served it at the
 root and did not catch this. The code is shown unchanged; to make it playable here, a copy of its own <code>strings.json</code> was also
 placed one folder up (<a href="strings.json">strings.json</a>).</div>`;
}

function buildRunPage(run, rec) {
    const v = rec.verification;
    const verified = v && v.status !== 'SKIPPED' && v.scenarios?.length;
    const t = rec.llm.totals;
    const repairs = (rec.loadCheck?.attempts ?? []).filter((a) => a.attempt > 1).length;
    const banner = verified
        ? `<div class="banner ${v.status === 'PASS' ? 'ok' : 'bad'}"><strong>Verified against the original: ${esc(v.status)}.</strong> ${esc(rec.distance.headline)}</div>`
        : !rec.loadCheck?.finalOk
            ? `<div class="banner bad"><strong>The build did not load, so it was not verified.</strong> ${esc(rec.distance.headline)}</div>`
            : `<div class="banner warn"><strong>Converted, NOT verified.</strong> There are no scripted scenarios for this file, so nothing compares it with the original automatically. What is listed under "Checked by hand" was observed by a person in a browser.</div>`;

    const stages = rec.stages.map((s) => `<tr><td>${esc(s.name)}</td><td class="${esc(s.status)}">${esc(s.status)}</td><td>${secs(s.ms)}</td><td>${esc(s.detail)}</td></tr>`).join('');
    const calls = rec.llm.calls.map((c) => `<tr><td>${esc(c.stage)}</td><td>${c.cached ? 'cached' : 'live'}</td><td>${num(c.inputTokens)}</td><td>${num(c.outputTokens)}</td><td>${secs(c.ms)}</td></tr>`).join('');
    const attempts = (rec.loadCheck?.attempts ?? []).map((a) => `<tr><td>${a.attempt === 1 ? 'first build' : `after repair ${a.attempt - 1}`}</td><td class="${a.ok ? 'PASS' : 'FAIL'}">${a.ok ? 'loaded' : 'failed'}</td><td>${a.errors.length ? a.errors.map((e) => `<code>${esc(e.slice(0, 300))}</code>`).join('<br>') : '-'}</td></tr>`).join('');
    const scen = verified ? `<h2>Verification (scripted scenarios, original played in Ruffle)</h2>
<table><tr><th>Scenario</th><th>Result</th><th>Original</th><th>Generated build</th><th>Notes</th></tr>
${v.scenarios.map((s) => {
        const o = s.original ?? {}; const g = s.generated ?? {};
        const ol = o.landingSpeed ? `landed=${o.landedByEnd}, ${o.landingSpeed.min}-${o.landingSpeed.max} m/s over ${o.landingSpeed.n} of ${o.runs} readable run(s)` : `landed=${o.landedByEnd}`;
        const gl = `${esc(g.crashState ?? '-')}${g.landingSpeed != null ? `, ${g.landingSpeed} m/s` : ''}`;
        return `<tr><td>${esc(s.scenarioId)}</td><td class="${esc(s.status)}">${esc(s.status)}</td><td>${esc(ol)}</td><td>${gl}</td><td>${esc(s.notes ?? '')}</td></tr>`;
    }).join('')}
</table>` : '';
    const facts = rec.distance.facts.map((f) => `<li>${esc(f)}</li>`).join('');
    const notMeasured = rec.distance.notMeasured.map((f) => `<li>${esc(f)}</li>`).join('');
    const honesty = rec.honestyNotes.map((f) => `<li>${esc(f)}</li>`).join('');
    const spec = rec.analyzer?.spec ?? {};
    const rules = (spec.rules ?? []).map((r) => `<li>${esc(r.description)} <span class="muted">(${esc(r.citation)})</span></li>`).join('');
    const notes = (spec.notes ?? []).map((n) => `<li>${esc(typeof n === 'string' ? n : JSON.stringify(n))}</li>`).join('');
    const assumptions = (rec.rewriter?.assumptions ?? []).map((a) => `<tr><td>${esc(a.description)}</td><td>${esc(a.choiceMade ?? '')}</td><td class="muted">${esc(a.citation ?? '')}</td></tr>`).join('');
    const sourceFiles = run.sourceFiles ?? [];
    const source = sourceFiles.length ? `<h2>Original ActionScript (extracted with FFDec)</h2>
${sourceFiles.map((f) => `<p class="muted"><code>${esc(f.name)}</code></p><pre>${esc(f.text)}</pre>`).join('')}` : '';
    const hand = run.handChecked?.length ? `<h2>Checked by hand</h2><ul>${run.handChecked.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : '';
    const iframeClass = run.origin === 'swf-phet' ? 'game' : 'game small';

    return page(run.title, `<nav><a href="../index.html">All real-model conversions</a> | <a href="../../index.html">Main demo</a></nav>
<h1>${esc(run.title)}</h1>
${run.intro ? `<p>${esc(run.intro)}</p>` : ''}
<p>Converted by <code>reanimator convert</code> with a real model:
 <code>${esc(rec.config.model)}</code> via <code>${esc(rec.config.baseUrlHost)}</code> (${esc(rec.config.providerKind)}), on ${esc(rec.startedAt.slice(0, 10))}.
 Input <code>${esc(rec.input.file)}</code>, ${num(rec.input.bytes)} bytes, SHA-256 <code>${esc(rec.input.sha256.slice(0, 16))}...</code>.</p>
${banner}
<ul>
<li><strong>Time:</strong> ${rec.wallSeconds} s end to end.</li>
<li><strong>Model calls:</strong> ${t.liveCalls} live, ${t.cachedCalls} cached; ${num(t.liveInputTokens)} tokens in, ${num(t.liveOutputTokens)} out. Cost: $0 (free model; no price configured).</li>
<li><strong>Repairs:</strong> ${repairs} (the first build ${rec.loadCheck?.attempts?.[0]?.ok ? 'loaded' : 'did not load'}).</li>
<li><strong>Output:</strong> ${num(rec.rewriter?.files?.length)} files, ${num(rec.rewriter?.assumptions?.length)} assumptions recorded by the Rewriter.</li>
</ul>
<h2>The generated build</h2>
${run.showBuild === false
        ? `<div class="banner bad"><strong>This build does not load.</strong> It is not embedded here. Its files are kept for inspection: <a href="build/index.html" target="_blank" rel="noopener">build/index.html</a> (expect an error).</div>`
        : `${stringsNote(run)}
<p class="muted">Model-written code, shown exactly as generated. Click inside the frame first so it receives key presses. <a href="build/index.html" target="_blank" rel="noopener">Open in a new tab</a>.</p>
<iframe class="${iframeClass}" src="build/index.html" title="Generated build: ${esc(run.title)}"></iframe>`}
${run.followUp ? `<div class="banner warn">${esc(run.followUp.text)} <a href="../${esc(run.followUp.slug)}/index.html">See the follow-up run</a>.</div>` : ''}
${hand}
${scen}
<h2>Pipeline stages</h2>
<table><tr><th>Stage</th><th>Status</th><th>Time</th><th>Detail</th></tr>${stages}</table>
<h2>Model calls</h2>
<table><tr><th>Call</th><th>Live/cached</th><th>Tokens in</th><th>Tokens out</th><th>Time</th></tr>${calls}</table>
<h2>Headless load check</h2>
<table><tr><th>Attempt</th><th>Result</th><th>Errors</th></tr>${attempts}</table>
<h2>What was measured, and what was not</h2>
<ul>${facts}</ul>
<details><summary>Not measured (${rec.distance.notMeasured.length})</summary><ul>${notMeasured}</ul></details>
<details><summary>Honesty notes (${rec.honestyNotes.length})</summary><ul>${honesty}</ul></details>
${source}
<h2>What the model understood</h2>
<details><summary>BehaviorSpec rules written by the Analyzer (${(spec.rules ?? []).length})</summary><ul>${rules}</ul></details>
<details><summary>Analyzer notes: open questions it could not resolve (${(spec.notes ?? []).length})</summary><ul>${notes}</ul></details>
<details open><summary>Assumptions the Rewriter made to fill gaps (${(rec.rewriter?.assumptions ?? []).length})</summary>
<table><tr><th>Gap</th><th>Choice made</th><th>Reason given</th></tr>${assumptions}</table></details>
<h2>Raw files</h2>
<ul><li><a href="report.html">Pipeline report (report.html)</a></li><li><a href="run-record.json">Run record (run-record.json)</a></li></ul>
${attributionFor(run.origin)}
`);
}

function buildIndex(entries, rejected) {
    const rows = entries.map(({ run, rec }) => {
        const v = rec.verification;
        const verified = v && v.status !== 'SKIPPED' && v.scenarios?.length;
        const result = verified ? `<span class="${esc(v.status)}">${esc(v.status)}</span>: ${esc(rec.distance.headline)}`
            : !rec.loadCheck?.finalOk ? `<span class="FAIL">Did not load</span> after ${(rec.loadCheck?.attempts ?? []).length - 1} repair(s); not verified`
            : '<strong>Not verified</strong> (no scenarios); checked by hand';
        const repairs = (rec.loadCheck?.attempts ?? []).filter((a) => a.attempt > 1).length;
        return `<tr><td><a href="${esc(run.slug)}/index.html">${esc(run.title)}</a></td><td>${result}</td><td>${rec.llm.totals.liveCalls}</td><td>${repairs}</td><td>${rec.wallSeconds} s</td></tr>`;
    }).join('');
    const rej = rejected.map((r) => `<tr><td><code>${esc(r.file)}</code></td><td>${esc(r.result)}</td><td>${esc(r.calls)}</td></tr>`).join('');
    const model = entries[0]?.rec.config.model ?? '';
    return page('Real-model conversions', `<nav><a href="../index.html">Main demo</a></nav>
<h1>Conversions made with a real model</h1>
<p>These builds were produced by <code>reanimator convert</code> calling <code>${esc(model)}</code> (a free model on OpenRouter),
 one run each. They are shown exactly as generated. Model output is not deterministic: another run can give different code and a
 different result.</p>
<div class="banner warn"><strong>Verification only works for Lunar Lander.</strong> The other conversions have no scripted scenarios,
 so nothing compares them with the original automatically. Their pages say what was checked by hand.</div>
<h2>Converted</h2>
<table><tr><th>Input</th><th>Result</th><th>Live model calls</th><th>Repairs</th><th>Time</th></tr>${rows}</table>
<h2>Not converted</h2>
<p class="muted">Other <a href="${SWFRS_URL}">swf-rs test files</a>, run through the same input check. Refusing ActionScript 3 and
 script-less files before any model call is the intended behaviour; two AS1/2 files were accepted but not converted, to save requests.</p>
<table><tr><th>File</th><th>What happened</th><th>Model calls</th></tr>${rej}</table>
<h2>What these runs show</h2>
<ul>
<li>The first build failed to load in ${entries.filter(({ rec }) => rec.loadCheck?.attempts?.[0]?.ok === false).length} of ${entries.length} runs, every time over how it loaded
 strings.json: as a JavaScript module (Lunar Lander) or with the obsolete <code>assert { type: 'json' }</code> syntax (the first two swf-rs runs).
 The Rewriter prompt was not changed to prevent this, so that the runs stay comparable.</li>
<li>A bug found by hand (Lunar Lander's <code>fetch('../strings.json')</code>) led to a stricter load check. Re-run with it, the same
 conversion no longer passes: two repairs did not fix it. A real pipeline fails like this, and the record shows exactly where.</li>
<li>The same input and model gave different code on a fresh clone (ClipActions: one repair the first time, none the second). Model output is not deterministic.</li>
</ul>
<p class="muted">Generated by <code>src/demo/build-run-pages.mjs</code> from each run's <code>run-record.json</code>.
 PhET material: CC BY 3.0, see <a href="../../NOTICE.md">NOTICE.md</a>. swf-rs material: MIT.</p>
`);
}

function rejectedRows() {
    const rows = [];
    if (!fs.existsSync(SWFRS_DIR)) return rows;
    const recBySha = new Map();
    for (const d of ['work/convert-swfrs']) {
        const root = path.join(REPO, d);
        if (!fs.existsSync(root)) continue;
        for (const id of fs.readdirSync(root)) {
            const f = path.join(root, id, 'run-record.json');
            if (fs.existsSync(f)) { const r = JSON.parse(fs.readFileSync(f, 'utf8')); recBySha.set(r.input.sha256, r); }
        }
    }
    const crypto = awaitCrypto;
    for (const name of fs.readdirSync(SWFRS_DIR).filter((n) => n.endsWith('.swf')).sort()) {
        const bytes = fs.readFileSync(path.join(SWFRS_DIR, name));
        const sha = crypto.createHash('sha256').update(bytes).digest('hex');
        const rec = recBySha.get(sha);
        if (rec?.outcome === 'completed') continue;
        const v = validateSwf(bytes);
        let result;
        if (!v.ok && v.code === 'as3') result = 'Refused by the input check: ActionScript 3 (out of scope).';
        else if (!v.ok && v.code === 'unsupported-compression') result = `LZMA-compressed: the app refuses it; the CLI lets it through with a warning${rec ? `, and the pipeline stopped at ${rec.failure?.stage}: ${rec.failure?.reason}` : ''}.`;
        else if (!v.ok) result = `Refused by the input check: ${v.code}.`;
        else if (rec) result = `Accepted, then stopped at ${rec.failure?.stage}: ${rec.failure?.reason}.`;
        else result = 'Accepted by the input check (AS1/2); not run through the pipeline.';
        rows.push({ file: name, result, calls: rec ? String(rec.llm.totals.liveCalls) : '0' });
    }
    return rows;
}
const awaitCrypto = await import('node:crypto');

// ---- main --------------------------------------------------------------------
fs.rmSync(OUT, { recursive: true, force: true });
const entries = [];
for (const run of RUNS) {
    const runDir = path.join(REPO, run.runDir);
    const rec = JSON.parse(fs.readFileSync(path.join(runDir, 'run-record.json'), 'utf8'));
    if (rec.outcome !== 'completed') throw new Error(`${run.slug}: run did not complete`);
    const dest = path.join(OUT, run.slug);
    fs.cpSync(path.join(runDir, 'build'), path.join(dest, 'build'), { recursive: true });
    fs.copyFileSync(path.join(runDir, 'report.html'), path.join(dest, 'report.html'));
    fs.copyFileSync(path.join(runDir, 'run-record.json'), path.join(dest, 'run-record.json'));
    if (run.copyStringsUp) fs.copyFileSync(path.join(runDir, 'build', 'strings.json'), path.join(dest, 'strings.json'));
    if (run.origin === 'swf-rs') {
        const src = walk(path.join(runDir, 'extract')).filter((f) => f.endsWith('.as')).sort();
        fs.mkdirSync(path.join(dest, 'source'), { recursive: true });
        fs.copyFileSync(path.join(SWFRS_DIR, 'LICENSE-MIT.txt'), path.join(dest, 'source', 'LICENSE-MIT.txt'));
        run.sourceFiles = src.map((f) => ({ name: path.relative(path.join(runDir, 'extract'), f).replace(/\\/g, '/'), text: fs.readFileSync(f, 'utf8') }));
        for (const f of run.sourceFiles) fs.writeFileSync(path.join(dest, 'source', path.basename(f.name)), f.text);
    }
    // the build must not reach the network: list any absolute URL in it
    const external = walk(path.join(dest, 'build')).flatMap((f) => (fs.readFileSync(f, 'utf8').match(/https?:\/\/[^\s'"`)]+/g) ?? []).map((u) => `${rel(f)}: ${u}`));
    if (external.length) console.warn(`${run.slug}: absolute URLs in the build (check them):\n  ${external.join('\n  ')}`);
    fs.writeFileSync(path.join(dest, 'index.html'), buildRunPage(run, rec));
    entries.push({ run, rec });
    console.log(`wrote ${rel(dest)}/index.html`);
}
fs.writeFileSync(path.join(OUT, 'index.html'), buildIndex(entries, rejectedRows()));
console.log(`wrote ${rel(path.join(OUT, 'index.html'))}`);

// Guard: a published file that git ignores would exist locally but 404 on GitHub Pages
// (this happened once: a generic `build/` rule in .gitignore dropped every generated build).
const { execFileSync } = await import('node:child_process');
const published = walk(OUT).map(rel);
let ignored = '';
try { ignored = execFileSync('git', ['check-ignore', '--stdin'], { cwd: REPO, input: published.join('\n') }).toString().trim(); }
catch (e) { if (e.status !== 1) throw e; }  // exit 1 = nothing ignored
if (ignored) { console.error(`ERROR: these published files are ignored by git and would 404 online:\n${ignored}`); process.exit(1); }
console.log(`checked: none of the ${published.length} published files is ignored by git`);
