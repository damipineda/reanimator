#!/usr/bin/env node
// One-command setup for a fresh clone: `npm run setup`.
// Plain Node ESM, no dependencies, idempotent: every step checks first and
// never overwrites an existing file. Prints a checklist and the next commands.
//
//   - Node >= 20 and `java -version` (FFDec needs Java)
//   - FFDec 26.6.0 -> tools/ffdec/ffdec.jar (zip pinned by SHA-256)
//   - Playwright Chromium (`npx playwright install chromium`)
//   - Ruffle nightly-2026-11-07 self-hosted -> local-samples/ruffle/ (pinned by
//     SHA-256; the build the verifier was calibrated with), only if missing
//   - swf-rs test SWFs (MIT/Apache) -> local-samples/swf-rs/, only if missing
//   - Lunar Lander SWF, only with --with-lunar-lander (license path not fully
//     confirmed, see README / samples/SOURCES.md), SHA-256 checked
//
// Zips are read with tests/helpers/zip-read.mjs (dependency-free reader that
// checks CRCs). If it rejects an archive (ZIP64, data descriptors, ...) we
// fall back to `tar -xf`, which reads zips on Windows 10+, macOS and Linux
// (bsdtar). Never prints environment variables.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const FFDEC = {
  label: 'FFDec 26.6.0',
  url: 'https://github.com/jindrapetrik/jpexs-decompiler/releases/download/version26.6.0/ffdec_26.6.0.zip',
  // digest published by the GitHub release API for this asset
  sha256: '91ca988d223ba111e0c73b70b2c4929e1d042083cae9c5be13bf605c5f5c2615',
  destDir: ['tools', 'ffdec'],
  marker: 'ffdec.jar',
};

export const RUFFLE = {
  label: 'Ruffle nightly-2026-11-07 (web-selfhosted)',
  url: 'https://github.com/ruffle-rs/ruffle/releases/download/nightly-2026-11-07/ruffle-nightly-2026_11_07-web-selfhosted.zip',
  sha256: '427125b393cf23c3c3b12f4384dcc8457ad10141b4927c9f10703297668d69ee',
  destDir: ['local-samples', 'ruffle'],
  marker: 'ruffle.js',
};

export const SWF_RS_BASE = 'https://raw.githubusercontent.com/Herschel/swf-rs/1f85a779acc001ade1faad72b45e3fbe6e97a3ca';
export const SWF_RS_FILES = [
  { name: 'DoAction-CS6.swf', src: 'tests/swfs/DoAction-CS6.swf' },
  { name: 'PlaceObject2-ClipActions-CS6.swf', src: 'tests/swfs/PlaceObject2-ClipActions-CS6.swf' },
  { name: 'Avm2Dummy.swf', src: 'tests/swfs/Avm2Dummy.swf' },
  { name: 'LICENSE-MIT.txt', src: 'LICENSE-MIT' },
];

export const LUNAR_LANDER = {
  url: 'https://archive.org/download/flash_lunar-lander/lunar-lander.swf',
  sha256: 'BFCC79493C0C7D189140A34C997563EB499C0A791FDFE969BB3463A2001A6A97',
  dest: ['local-samples', 'lunar-lander.swf'],
};

export const MIN_NODE_MAJOR = 20;
export const RECOMMENDED_JAVA_MAJOR = 17;

// ---------- pure helpers (unit-tested in tests/setup.test.mjs) ----------

export function parseArgs(argv) {
  const opts = { withLunarLander: false, help: false, unknown: [] };
  for (const a of argv) {
    if (a === '--with-lunar-lander') opts.withLunarLander = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else opts.unknown.push(a);
  }
  return opts;
}

/** 'v24.22.1' or '24.22.1' -> 24; null if unparseable. */
export function parseNodeMajor(version) {
  const m = /^v?(\d+)\./.exec(String(version ?? '').trim());
  return m ? Number(m[1]) : null;
}

/**
 * Parses `java -version` output (printed on stderr). Handles both the modern
 * scheme ('openjdk version "21.0.10" ...') and the legacy one
 * ('java version "1.8.0_301"' -> major 8). Returns null if no version string.
 */
export function parseJavaVersion(text) {
  const s = String(text ?? '');
  const firstLine = s.split(/\r?\n/).find((l) => l.trim() !== '')?.trim() ?? '';
  const m = /version "([^"]+)"/.exec(s);
  if (!m) return null;
  const version = m[1];
  const parts = version.split(/[._+-]/).map((p) => Number(p));
  let major = parts[0];
  if (major === 1 && Number.isFinite(parts[1])) major = parts[1];
  if (!Number.isFinite(major)) return null;
  return { version, major, firstLine };
}

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** Case-insensitive, whitespace-tolerant SHA-256 hex comparison. */
export function sha256Matches(actual, expected) {
  const norm = (h) => String(h ?? '').trim().toLowerCase();
  const a = norm(actual);
  return /^[0-9a-f]{64}$/.test(a) && a === norm(expected);
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '?';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Download plan for the swf-rs samples: one item per file, skip=true if it exists. */
export function planSampleDownloads(repoRoot, existsFn = fs.existsSync) {
  const dir = path.join(repoRoot, 'local-samples', 'swf-rs');
  return SWF_RS_FILES.map((f) => {
    const dest = path.join(dir, f.name);
    return { name: f.name, url: `${SWF_RS_BASE}/${f.src}`, dest, skip: existsFn(dest) };
  });
}

/**
 * Resolves an archive entry name under root, refusing absolute names, drive
 * letters and anything that would land outside root (zip-slip).
 */
export function safeTarget(root, name) {
  const r = path.resolve(root);
  if (/^([a-zA-Z]:|[\\/])/.test(name)) throw new Error(`unsafe archive entry: ${name}`);
  const target = path.resolve(r, ...name.split(/[\\/]/));
  if (target !== r && !target.startsWith(r + path.sep)) throw new Error(`unsafe archive entry: ${name}`);
  return target;
}

/**
 * If every file entry sits under the same single top-level folder and the
 * marker file is not at the archive root, returns that folder ('name/') so it
 * can be stripped; otherwise ''. Used so ruffle.js / ffdec.jar end up directly
 * in the destination folder whatever the archive layout.
 */
export function commonTopDir(names, marker) {
  const files = names.filter((n) => !n.endsWith('/'));
  if (files.length === 0 || files.includes(marker)) return '';
  const tops = new Set(files.map((n) => (n.includes('/') ? n.slice(0, n.indexOf('/') + 1) : '')));
  if (tops.size !== 1) return '';
  const [top] = tops;
  return top && files.includes(top + marker) ? top : '';
}

// ---------- side-effecting steps ----------

const results = [];
function record(name, status, detail, required = true) {
  results.push({ name, status, detail, required });
  const icon = { ok: '[ok]  ', skip: '[ok]  ', warn: '[warn]', fail: '[FAIL]' }[status];
  console.log(`${icon} ${name}: ${detail}`);
}

async function fetchBuffer(url) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Downloads url to dest via a temp file + rename. Never overwrites dest.
 * If expectedSha256 is given, a mismatch deletes the temp file and throws.
 */
export async function downloadTo(url, dest, expectedSha256) {
  console.log(`       downloading ${url}`);
  const buf = await fetchBuffer(url);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.download-${process.pid}`;
  fs.writeFileSync(tmp, buf);
  if (expectedSha256) {
    const actual = sha256Hex(fs.readFileSync(tmp));
    if (!sha256Matches(actual, expectedSha256)) {
      fs.rmSync(tmp, { force: true });
      throw new Error(`SHA-256 mismatch (got ${actual}, expected ${expectedSha256.toLowerCase()}); file deleted`);
    }
  }
  if (fs.existsSync(dest)) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`${dest} appeared during download; left untouched`);
  }
  fs.renameSync(tmp, dest);
  console.log(`       saved ${path.relative(REPO_ROOT, dest)} (${formatBytes(buf.length)})`);
  return buf.length;
}

/** Extracts zipFile into stagingDir. Returns a description of the method used. */
async function extractArchive(zipFile, stagingDir) {
  try {
    const { readZip } = await import(pathToFileURL(path.join(REPO_ROOT, 'tests', 'helpers', 'zip-read.mjs')).href);
    const entries = readZip(fs.readFileSync(zipFile));
    let n = 0;
    for (const e of entries) {
      if (e.name.endsWith('/')) continue; // directory entry
      const target = safeTarget(stagingDir, e.name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, e.data, { flag: 'wx' });
      n++;
    }
    return `tests/helpers/zip-read.mjs, ${n} files`;
  } catch (err) {
    console.log(`       zip-read.mjs could not read the archive (${err.message}); falling back to tar -xf`);
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDir, { recursive: true });
    const r = spawnSync('tar', ['-xf', zipFile, '-C', stagingDir], { encoding: 'utf8' });
    if (r.error || r.status !== 0) {
      throw new Error(`tar -xf failed: ${r.error?.message ?? (r.stderr || `exit ${r.status}`).trim()} (on Windows, the system tar.exe in System32 reads zips; GNU tar does not)`);
    }
    return 'tar -xf (fallback)';
  }
}

/** Moves src's contents into dest without overwriting anything already in dest. */
function mergeInto(src, dest) {
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(src, dest);
    return;
  }
  fs.cpSync(src, dest, { recursive: true, force: false, errorOnExist: false });
}

/** Downloads a pinned zip and installs it into destDir so that marker sits at its root. */
export async function installZip(spec, destDir = path.join(REPO_ROOT, ...spec.destDir)) {
  const downloads = path.join(REPO_ROOT, 'tools', '_downloads');
  const zipFile = path.join(downloads, path.basename(new URL(spec.url).pathname));
  const staging = `${destDir}.setup-staging`;
  if (!fs.existsSync(zipFile)) {
    await downloadTo(spec.url, zipFile, spec.sha256);
  } else if (!sha256Matches(sha256Hex(fs.readFileSync(zipFile)), spec.sha256)) {
    throw new Error(`cached ${path.relative(REPO_ROOT, zipFile)} has the wrong SHA-256; delete it and re-run`);
  } else {
    console.log(`       using cached ${path.relative(REPO_ROOT, zipFile)}`);
  }
  fs.rmSync(staging, { recursive: true, force: true }); // our own scratch dir from an interrupted run
  fs.mkdirSync(staging, { recursive: true });
  try {
    const method = await extractArchive(zipFile, staging);
    const names = listFiles(staging);
    const top = commonTopDir(names, spec.marker);
    const src = top ? path.join(staging, top) : staging;
    if (!fs.existsSync(path.join(src, spec.marker))) {
      throw new Error(`${spec.marker} not found in archive (layout: ${names.slice(0, 5).join(', ')}...)`);
    }
    mergeInto(src, destDir);
    fs.rmSync(zipFile, { force: true });
    return method;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function listFiles(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) listFiles(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

function checkNode() {
  const major = parseNodeMajor(process.version);
  if (major !== null && major >= MIN_NODE_MAJOR) record('Node.js', 'ok', `${process.version}`);
  else record('Node.js', 'fail', `${process.version} found, Node ${MIN_NODE_MAJOR}+ required (https://nodejs.org)`);
}

function checkJava() {
  const r = spawnSync('java', ['-version'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) {
    record('Java', 'fail', `\`java -version\` failed (${r.error?.code ?? `exit ${r.status}`}). Install Java ${RECOMMENDED_JAVA_MAJOR}+ (e.g. https://adoptium.net) and make sure \`java\` is on PATH`);
    return;
  }
  const v = parseJavaVersion(`${r.stderr}\n${r.stdout}`);
  if (!v) record('Java', 'warn', 'java runs but its version could not be parsed');
  else if (v.major < RECOMMENDED_JAVA_MAJOR) record('Java', 'warn', `${v.firstLine} (Java ${RECOMMENDED_JAVA_MAJOR}+ recommended, e.g. https://adoptium.net)`);
  else record('Java', 'ok', v.firstLine);
}

async function stepFfdec() {
  const jar = path.join(REPO_ROOT, ...FFDEC.destDir, FFDEC.marker);
  if (fs.existsSync(jar)) return record('FFDec', 'skip', `already installed (${path.relative(REPO_ROOT, jar)})`);
  try {
    const method = await installZip(FFDEC);
    record('FFDec', 'ok', `installed ${path.relative(REPO_ROOT, jar)} (unzipped with ${method})`);
  } catch (err) {
    record('FFDec', 'fail', `${err.message} [${FFDEC.url}]`);
  }
}

function stepPlaywright() {
  console.log('       running: npx playwright install chromium');
  const r = spawnSync('npx playwright install chromium', { cwd: REPO_ROOT, stdio: 'inherit', shell: true });
  if (r.error || r.status !== 0) record('Playwright Chromium', 'fail', `\`npx playwright install chromium\` failed (${r.error?.message ?? `exit ${r.status}`}); did you run \`npm install\`?`);
  else record('Playwright Chromium', 'ok', 'installed (used by the load check and verifier)');
}

async function stepRuffle() {
  const js = path.join(REPO_ROOT, ...RUFFLE.destDir, RUFFLE.marker);
  if (fs.existsSync(js)) return record('Ruffle', 'skip', `already present (${path.relative(REPO_ROOT, js)}), left untouched`, false);
  try {
    const method = await installZip(RUFFLE);
    record('Ruffle', 'ok', `${RUFFLE.label} installed in ${RUFFLE.destDir.join('/')}/ (unzipped with ${method})`, false);
  } catch (err) {
    record('Ruffle', 'warn', `${err.message} [${RUFFLE.url}] (only needed to verify Lunar Lander)`, false);
  }
}

async function stepSamples() {
  const plan = planSampleDownloads(REPO_ROOT);
  const failed = [];
  let fetched = 0;
  for (const item of plan) {
    if (item.skip) continue;
    try {
      await downloadTo(item.url, item.dest);
      fetched++;
    } catch (err) {
      console.log(`       failed ${item.url}: ${err.message}`);
      failed.push(item.name);
    }
  }
  const skipped = plan.filter((p) => p.skip).length;
  const detail = `local-samples/swf-rs/: ${fetched} downloaded, ${skipped} already present`;
  if (failed.length) record('Sample SWFs (swf-rs)', 'fail', `${detail}, failed: ${failed.join(', ')}`);
  else record('Sample SWFs (swf-rs)', 'ok', detail);
}

async function stepLunarLander(withLunarLander) {
  const dest = path.join(REPO_ROOT, ...LUNAR_LANDER.dest);
  const rel = LUNAR_LANDER.dest.join('/');
  if (fs.existsSync(dest)) {
    const ok = sha256Matches(sha256Hex(fs.readFileSync(dest)), LUNAR_LANDER.sha256);
    return record('Lunar Lander SWF', ok ? 'skip' : 'warn', `already present (${rel}), ${ok ? 'SHA-256 matches' : 'SHA-256 differs from the calibrated copy'}, left untouched`, false);
  }
  if (!withLunarLander) {
    return record('Lunar Lander SWF', 'skip', `not downloaded (opt-in: license path not fully confirmed, see README). Get it with \`npm run setup -- --with-lunar-lander\` or download ${LUNAR_LANDER.url} to ${rel} (SHA-256 ${LUNAR_LANDER.sha256})`, false);
  }
  try {
    await downloadTo(LUNAR_LANDER.url, dest, LUNAR_LANDER.sha256);
    record('Lunar Lander SWF', 'ok', `${rel} downloaded, SHA-256 verified`);
  } catch (err) {
    record('Lunar Lander SWF', 'fail', `${err.message} [${LUNAR_LANDER.url}]`);
  }
}

function printSummary() {
  const failedRequired = results.filter((r) => r.status === 'fail' && r.required);
  const win = process.platform === 'win32';
  const setVar = (k, v) => (win ? `$env:${k} = "${v}"` : `export ${k}="${v}"`);
  console.log('\n== Summary ==');
  for (const r of results) console.log(`  ${r.status === 'fail' ? 'FAIL' : r.status === 'warn' ? 'warn' : ' ok '}  ${r.name}`);
  if (failedRequired.length) {
    console.log(`\nSetup incomplete: ${failedRequired.map((r) => r.name).join(', ')} failed (see above). Fix and re-run \`npm run setup\` (it skips what is already done).`);
    return 1;
  }
  console.log('\nReady. Next steps:');
  console.log(`  1. Configure the LLM (OpenRouter via its OpenAI-compatible API)${win ? ' in PowerShell' : ''}:`);
  console.log(`       ${setVar('REANIMATOR_LLM_PROVIDER', 'openai-compatible')}`);
  console.log(`       ${setVar('REANIMATOR_LLM_BASE_URL', 'https://openrouter.ai/api/v1')}`);
  console.log(`       ${setVar('REANIMATOR_LLM_MODEL', 'nvidia/nemotron-3-ultra-550b-a55b:free')}`);
  console.log(`       ${setVar('REANIMATOR_LLM_MAX_TOKENS', '32000')}`);
    console.log(`       ${setVar('REANIMATOR_LLM_API_KEY', '<your free key from openrouter.ai>')}`);
  console.log('  2. Convert a sample:  npm run convert -- local-samples/swf-rs/PlaceObject2-ClipActions-CS6.swf');
  console.log('  3. Or use the local app (127.0.0.1):  npm run app');
  return 0;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log('Usage: npm run setup [-- --with-lunar-lander]');
    return 0;
  }
  if (opts.unknown.length) console.log(`(ignoring unknown arguments: ${opts.unknown.join(' ')})`);
  console.log(`Reanimator setup (${REPO_ROOT})\n`);
  checkNode();
  checkJava();
  await stepFfdec();
  stepPlaywright();
  await stepRuffle();
  await stepSamples();
  await stepLunarLander(opts.withLunarLander);
  const downloads = path.join(REPO_ROOT, 'tools', '_downloads');
  try { fs.rmdirSync(downloads); } catch { /* not empty or absent: keep */ }
  return printSummary();
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
