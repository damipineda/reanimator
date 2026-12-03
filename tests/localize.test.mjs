// Localization (Requirement 7; design.md property 4 "identity translation
// -> byte-identical output"). The real builds under src/rewrite/ (and the
// CLI build under work/convert/, when present) are only read, never
// written: every localized copy goes to a fresh temp directory.
//
// Neither real strings.json contains placeholder tokens (both build
// sentences by concatenation in code, e.g. landingSpeed_str + speed +
// landingSpeedUnitSuffix), so token handling is exercised with synthetic
// strings files.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fc from 'fast-check';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import {
  readStrings, makeTemplate, validateTranslation, localizeBuild, runLocalizeCli, extractTokens, serializeLike, LocalizeError,
} from '../src/localize/localize.ts';
import { startStaticServer, stopStaticServer } from '../src/verify/static-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..');
const FRESH_BUILD = path.join(REPO, 'src', 'rewrite', 'fresh-session-2026-11-16', 'rewriter-output');
const REFERENCE_BUILD = path.join(REPO, 'src', 'rewrite', 'reference', 'lunar-lander');
const REFERENCE_STRINGS = path.join(REPO, 'src', 'rewrite', 'reference', 'strings.json');
const CLI_BUILD = path.join(REPO, 'work', 'convert', 'bfcc79493c0c7d18', 'build'); // optional, gitignored

let TMP;
let counter = 0;
const fresh = (name = 'd') => path.join(TMP, `${name}-${++counter}`);
beforeAll(() => { TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'reanimator-localize-')); });
afterAll(() => { if (TMP) fs.rmSync(TMP, { recursive: true, force: true }); });

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
/** rel ('/'-separated) -> sha256 of every file under dir. */
function hashTree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else out[path.relative(dir, p).split(path.sep).join('/')] = sha(fs.readFileSync(p));
    }
  };
  walk(dir);
  return out;
}
/** Expected output tree: build files + strings file, relative to their smallest common ancestor. */
function expectedTree(buildDir, stringsPath) {
  let root = path.resolve(buildDir);
  const s = path.resolve(stringsPath);
  while (path.relative(root, s).startsWith('..')) root = path.dirname(root);
  const out = {};
  for (const [rel, h] of Object.entries(hashTree(buildDir))) {
    out[path.relative(root, path.join(buildDir, rel)).split(path.sep).join('/')] = h;
  }
  out[path.relative(root, s).split(path.sep).join('/')] = sha(fs.readFileSync(s));
  return { tree: out, stringsRel: path.relative(root, s).split(path.sep).join('/') };
}
const readJson = (p) => { const t = fs.readFileSync(p, 'utf8'); return JSON.parse(t.charCodeAt(0) === 0xfeff ? t.slice(1) : t); };
const clone = (x) => JSON.parse(JSON.stringify(x));

/** Deep copy with object keys reordered by a seeded shuffle (still deep-equal). */
function shuffleKeys(v, seed) {
  let s = seed >>> 0 || 1;
  const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 2 ** 32; };
  const rec = (x) => {
    if (Array.isArray(x)) return x.map(rec);
    if (x && typeof x === 'object') {
      const keys = Object.keys(x);
      for (let i = keys.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [keys[i], keys[j]] = [keys[j], keys[i]]; }
      const o = {};
      for (const k of keys) o[k] = rec(x[k]);
      return o;
    }
    return x;
  };
  return rec(v);
}

/** Replace every string leaf of `orig` using pick(original, path) (deep, order-preserving). */
function mapStrings(orig, pick, segs = []) {
  if (typeof orig === 'string') return pick(orig, segs);
  if (Array.isArray(orig)) return orig.map((x, i) => mapStrings(x, pick, [...segs, i]));
  if (orig && typeof orig === 'object') {
    const o = {};
    for (const k of Object.keys(orig)) o[k] = mapStrings(orig[k], pick, [...segs, k]);
    return o;
  }
  return orig;
}
function countStrings(v) {
  if (typeof v === 'string') return 1;
  if (Array.isArray(v)) return v.reduce((n, x) => n + countStrings(x), 0);
  if (v && typeof v === 'object') return Object.values(v).reduce((n, x) => n + countStrings(x), 0);
  return 0;
}

// ------------------------------------------------------------ arbitraries

const TOKENS = ['{name}', '{0}', '{1}', '%s', '%d', '%1$s', '%.2f', '${count}', '{{user}}'];
// Plain text never contains token syntax characters, so concatenating
// pieces and tokens cannot create or destroy tokens.
const plainArb = fc.oneof(
  fc.string({ maxLength: 10 }),
  fc.string({ unit: 'binary', maxLength: 6 }),
  fc.constantFrom(' ', '\n', '\r\n', '"', '\\', '\t', 'ñ', '→', '😀'),
).map((s) => s.replace(/[{}%$]/g, ''));
const textArb = fc.array(fc.oneof({ weight: 3, arbitrary: plainArb }, { weight: 1, arbitrary: fc.constantFrom(...TOKENS) }), { maxLength: 5 }).map((a) => a.join(''));
const keyArb = fc.oneof(fc.string({ minLength: 1, maxLength: 8 }), fc.constantFrom('label', 'value', 'a b', 'ключ', 'x"y'))
  .filter((k) => k !== '__proto__');
const { node: nodeArb } = fc.letrec((tie) => ({
  node: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    { weight: 5, arbitrary: textArb },
    fc.integer(), fc.boolean(), fc.constant(null),
    fc.array(tie('node'), { maxLength: 3 }),
    fc.dictionary(keyArb, tie('node'), { maxKeys: 4 }),
  ),
}));
const stringsObjArb = fc.dictionary(keyArb, nodeArb, { minKeys: 1, maxKeys: 6 });
const formatArb = fc.record({
  indent: fc.constantFrom(0, 1, 2, 4, '\t'),
  eol: fc.constantFrom('\n', '\r\n'),
  trailing: fc.boolean(),
  bom: fc.boolean(),
  asciiEscape: fc.boolean(),
});
function serialize(obj, f) {
  let s = JSON.stringify(obj, null, f.indent);
  if (f.asciiEscape) s = s.replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  s = s.replace(/\n/g, f.eol); // raw newlines only occur between tokens; newlines in strings are escaped
  return Buffer.from((f.bom ? '\uFEFF' : '') + s + (f.trailing ? f.eol : ''), 'utf8');
}
const otherFilesArb = fc.array(
  fc.record({
    dirs: fc.array(fc.stringMatching(/^[a-z]{1,4}$/), { maxLength: 2 }),
    name: fc.stringMatching(/^[a-z]{1,5}\.(js|html|png|json|css)$/),
    data: fc.uint8Array({ maxLength: 64 }),
  }),
  { maxLength: 6 },
);
// Where the build loads its strings from.
const layoutArb = fc.constantFrom('inside', 'inside-sub', 'parent', 'cousin');
const buildArb = fc.record({ strings: stringsObjArb, format: formatArb, files: otherFilesArb, layout: layoutArb });

/** Writes a synthetic build; returns { buildDir, stringsPath (explicit or undefined), stringsFile }. */
function writeSynthetic({ strings, format, files, layout }) {
  const root = fresh('syn');
  const buildDir = layout === 'cousin' ? path.join(root, 'app', 'build') : path.join(root, 'build');
  const stringsFile = {
    inside: path.join(buildDir, 'strings.json'),
    'inside-sub': path.join(buildDir, 'i18n', 'strings.json'),
    parent: path.join(root, 'strings.json'),
    cousin: path.join(root, 'i18n', 'texts.json'),
  }[layout];
  fs.mkdirSync(buildDir, { recursive: true });
  for (const f of files) {
    const abs = path.join(buildDir, ...f.dirs, f.name);
    if (path.resolve(abs) === path.resolve(stringsFile)) continue;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, f.data);
  }
  fs.mkdirSync(path.dirname(stringsFile), { recursive: true });
  fs.writeFileSync(stringsFile, serialize(strings, format));
  return { buildDir, stringsPath: layout === 'inside' ? undefined : stringsFile, stringsFile };
}

/** Random translation of `original` keeping each string's placeholder tokens (shuffled, same multiset). */
const translationArb = (original) => fc.tuple(
  fc.array(fc.array(plainArb, { minLength: 1, maxLength: 12 }), { minLength: countStrings(original), maxLength: countStrings(original) }),
  fc.integer(),
).map(([pieces, seed]) => {
  let i = 0;
  let s = seed >>> 0 || 7;
  return mapStrings(original, (o) => {
    const p = pieces[i++];
    const toks = extractTokens(o);
    for (let k = toks.length - 1; k > 0; k--) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; const j = s % (k + 1); [toks[k], toks[j]] = [toks[j], toks[k]]; }
    let out = '';
    // (a digit right before '%' would turn a printf token into a percentage)
    for (let k = 0; k < toks.length; k++) { const piece = p[k % p.length]; out += piece + (/\d$/.test(piece) ? ' ' : '') + toks[k]; }
    return out + p[toks.length % p.length];
  });
});

const REAL = [
  { name: 'AI-only build (strings.json inside)', buildDir: FRESH_BUILD, stringsPath: undefined, stringsFile: path.join(FRESH_BUILD, 'strings.json') },
  { name: 'reference rebuild (../strings.json, explicit stringsPath)', buildDir: REFERENCE_BUILD, stringsPath: REFERENCE_STRINGS, stringsFile: REFERENCE_STRINGS },
  ...(fs.existsSync(path.join(CLI_BUILD, 'strings.json'))
    ? [{ name: 'CLI build work/convert/bfcc79493c0c7d18/build (local only)', buildDir: CLI_BUILD, stringsPath: undefined, stringsFile: path.join(CLI_BUILD, 'strings.json') }]
    : []),
];

// ------------------------------------------------------------------ tests

describe('readStrings / makeTemplate / extractTokens', () => {
  it('reads the AI-only build from <build>/strings.json', () => {
    const r = readStrings(FRESH_BUILD);
    expect(path.resolve(r.stringsPath)).toBe(path.join(FRESH_BUILD, 'strings.json'));
    expect(r.insideBuild).toBe(true);
    expect(r.relativeToBuild).toBe('strings.json');
    expect(r.strings.heightLabel).toBe('Height');
  });
  it('reads the reference rebuild through an explicit stringsPath (outside the build)', () => {
    const r = readStrings(REFERENCE_BUILD, { stringsPath: REFERENCE_STRINGS });
    expect(r.insideBuild).toBe(false);
    expect(r.relativeToBuild).toBe('../strings.json'); // what src/strings.js fetches
    expect(r.strings.fuel.value).toBe('Fuel (kg)');
  });
  it('without stringsPath, the reference rebuild fails with a hint to pass --strings', () => {
    expect(() => readStrings(REFERENCE_BUILD)).toThrow(/--strings/);
  });
  it('template has the same keys, order and values', () => {
    for (const b of REAL) {
      const { strings } = readStrings(b.buildDir, { stringsPath: b.stringsPath });
      const t = makeTemplate(strings);
      expect(t).not.toBe(strings);
      expect(JSON.stringify(t)).toBe(JSON.stringify(strings));
      expect(validateTranslation(strings, t)).toEqual([]);
    }
  });
  it('real strings files contain no placeholder tokens (so concatenation, not tokens, is what they use)', () => {
    for (const b of REAL) {
      const { strings } = readStrings(b.buildDir, { stringsPath: b.stringsPath });
      const found = [];
      mapStrings(strings, (s) => { found.push(...extractTokens(s)); return s; });
      expect(found).toEqual([]);
    }
  });
  it('recognises the supported token styles and ignores %% and plain braces-free text', () => {
    expect(extractTokens('Hi {name}, {0} of {1} ${n} {{user}} %s %d %1$s %.2f 100%% done')).toEqual(
      ['{name}', '{0}', '{1}', '${n}', '{{user}}', '%s', '%d', '%1$s', '%.2f']);
    expect(extractTokens('Landing speed = ')).toEqual([]);
    expect(extractTokens('Easy big zones = 5 points ( v < 2 m/s).')).toEqual([]);
    expect(extractTokens('high- but not 100%-confidence, 50%s off')).toEqual([]); // percentages, not printf
    expect(extractTokens('done: %d%')).toEqual(['%d']);
  });
});

describe('property 4: identity translation -> byte-identical output', () => {
  for (const b of REAL) {
    it(`real: ${b.name} (any key order of the identity translation)`, () => {
      const { strings } = readStrings(b.buildDir, { stringsPath: b.stringsPath });
      const exp = expectedTree(b.buildDir, b.stringsFile);
      fc.assert(fc.property(fc.integer(), (seed) => {
        const outDir = fresh('real-id');
        const r = localizeBuild({ buildDir: b.buildDir, translation: shuffleKeys(makeTemplate(strings), seed), outDir, stringsPath: b.stringsPath });
        expect(r.identity).toBe(true);
        expect(hashTree(outDir)).toEqual(exp.tree);
        expect(path.relative(outDir, r.outStringsPath).split(path.sep).join('/')).toBe(exp.stringsRel);
      }), { numRuns: 8 });
    });
  }
  it('reference rebuild: output mirrors lunar-lander/ + strings.json and reports the layout', () => {
    const outDir = fresh('ref-layout');
    const r = localizeBuild({ buildDir: REFERENCE_BUILD, translation: makeTemplate(readStrings(REFERENCE_BUILD, { stringsPath: REFERENCE_STRINGS }).strings), outDir, stringsPath: REFERENCE_STRINGS });
    expect(r.mirroredParentLayout).toBe(true);
    expect(r.outBuildDir).toBe(path.join(outDir, 'lunar-lander'));
    expect(r.outStringsPath).toBe(path.join(outDir, 'strings.json'));
    expect(r.stringsRelativeToBuild).toBe('../strings.json');
    expect(r.note).toMatch(/lunar-lander\/index\.html/);
    expect(Object.keys(hashTree(outDir)).filter((f) => !f.startsWith('lunar-lander/'))).toEqual(['strings.json']);
  });
  it('synthetic builds (random strings, formatting, files and layout)', () => {
    fc.assert(fc.property(buildArb, fc.integer(), (spec, seed) => {
      const b = writeSynthetic(spec);
      const exp = expectedTree(b.buildDir, b.stringsFile);
      const outDir = fresh('syn-id');
      const { strings } = readStrings(b.buildDir, { stringsPath: b.stringsPath });
      const r = localizeBuild({ buildDir: b.buildDir, translation: shuffleKeys(makeTemplate(strings), seed), outDir, stringsPath: b.stringsPath });
      expect(r.identity).toBe(true);
      expect(hashTree(outDir)).toEqual(exp.tree);
    }), { numRuns: 60 });
  });
});

describe('property: any valid translation changes only the strings file', () => {
  function check(b, translation, strings) {
    const exp = expectedTree(b.buildDir, b.stringsFile);
    expect(validateTranslation(strings, translation).filter((p) => p.severity === 'error')).toEqual([]);
    const outDir = fresh('tr');
    const r = localizeBuild({ buildDir: b.buildDir, translation, outDir, stringsPath: b.stringsPath });
    const got = hashTree(outDir);
    expect(Object.keys(got).sort()).toEqual(Object.keys(exp.tree).sort());
    for (const [rel, h] of Object.entries(exp.tree)) if (rel !== exp.stringsRel) expect(got[rel], rel).toBe(h);
    const written = fs.readFileSync(r.outStringsPath);
    const parsed = readJson(r.outStringsPath);
    expect(parsed).toEqual(translation);
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(translation)); // key order too
    // Formatting preserved: translating back reproduces the original bytes,
    // except that a \uXXXX-escaped non-ASCII original is only re-escaped
    // while the file still shows that style (it is inferred per file).
    const back = serializeLike(written, translation, strings);
    const orig = fs.readFileSync(b.stringsFile);
    const unescape = (buf) => buf.toString('utf8').replace(/\\u(?!00[0-7])([0-9a-fA-F]{4})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
    if (!back.equals(orig)) expect(unescape(back)).toBe(unescape(orig));
  }
  for (const b of REAL) {
    it(`real: ${b.name}`, () => {
      const { strings } = readStrings(b.buildDir, { stringsPath: b.stringsPath });
      fc.assert(fc.property(translationArb(strings), (t) => check(b, t, strings)), { numRuns: 8 });
    });
  }
  it('synthetic builds (tokens kept, shuffled)', () => {
    fc.assert(fc.property(buildArb.chain((spec) => fc.tuple(fc.constant(spec), translationArb(spec.strings))), ([spec, t]) => {
      const b = writeSynthetic(spec);
      const { strings } = readStrings(b.buildDir, { stringsPath: b.stringsPath });
      check(b, t, strings);
    }), { numRuns: 60 });
  });
  it('one changed label in the AI-only build changes exactly one line of strings.json', () => {
    const { strings, raw } = readStrings(FRESH_BUILD);
    const outDir = fresh('one-line');
    const r = localizeBuild({ buildDir: FRESH_BUILD, translation: { ...clone(strings), heightLabel: 'Altura' }, outDir });
    const a = raw.toString('utf8').split('\n');
    const b = fs.readFileSync(r.outStringsPath, 'utf8').split('\n');
    expect(b.length).toBe(a.length);
    const diff = a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y);
    expect(diff).toEqual([[a.find((l) => l.includes('"heightLabel"')), a.find((l) => l.includes('"heightLabel"')).replace('"Height"', '"Altura"')]]);
  });
  it('reference rebuild keeps its column alignment and CR/LF when one value changes', () => {
    const { strings, raw } = readStrings(REFERENCE_BUILD, { stringsPath: REFERENCE_STRINGS });
    const t = clone(strings);
    t.fuel.value = 'Combustible (kg)';
    const outDir = fresh('ref-one');
    const r = localizeBuild({ buildDir: REFERENCE_BUILD, translation: t, outDir, stringsPath: REFERENCE_STRINGS });
    const out = fs.readFileSync(r.outStringsPath, 'utf8');
    expect(out).toBe(raw.toString('utf8').replace('"value": "Fuel (kg)"', '"value": "Combustible (kg)"'));
  });
});

describe('rejections', () => {
  const base = () => clone(readStrings(FRESH_BUILD).strings);
  function expectRejected(translation, kind, opts = {}) {
    const outDir = opts.outDir ?? fresh('rej');
    let err;
    try { localizeBuild({ buildDir: opts.buildDir ?? FRESH_BUILD, translation, outDir, stringsPath: opts.stringsPath }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(LocalizeError);
    if (kind) expect(err.problems.map((p) => p.kind)).toContain(kind);
    if (!opts.outDir) expect(fs.existsSync(outDir)).toBe(false); // nothing written
    return err;
  }
  it('missing key', () => { const t = base(); delete t.fuelLabel; expect(expectRejected(t, 'missing-key').problems[0].path).toBe('$.fuelLabel'); });
  it('extra key', () => { const t = base(); t.bogus = 'x'; expect(expectRejected(t, 'extra-key').problems[0].path).toBe('$.bogus'); });
  it('wrong type (number where the original has a string)', () => { const t = base(); t.scoreLabel = 42; expectRejected(t, 'wrong-type'); });
  it('wrong type / structure in the nested reference format', () => {
    const { strings } = readStrings(REFERENCE_BUILD, { stringsPath: REFERENCE_STRINGS });
    const t1 = clone(strings); t1.fuel = 'Combustible';
    expectRejected(t1, 'structure', { buildDir: REFERENCE_BUILD, stringsPath: REFERENCE_STRINGS });
    const t2 = clone(strings); t2.fuel.value = ['Combustible'];
    expectRejected(t2, 'wrong-type', { buildDir: REFERENCE_BUILD, stringsPath: REFERENCE_STRINGS });
    const t3 = clone(strings); t3.fuel.chid = 46;
    expectRejected(t3, 'changed-non-string', { buildDir: REFERENCE_BUILD, stringsPath: REFERENCE_STRINGS });
  });
  it('top level not an object', () => { expectRejected(['Height'], 'structure'); expectRejected(null, 'structure'); });
  it('dropped, extra or duplicated placeholder tokens (every token style)', () => {
    for (const tok of TOKENS) {
      const o = { msg: `A ${tok} B ${tok}`, n: 1 };
      expect(validateTranslation(o, { msg: `X ${tok} Y ${tok}`, n: 1 })).toEqual([]);
      expect(validateTranslation(o, { msg: `X ${tok} Y ${tok} Z`, n: 1 })).toEqual([]);
      const dropped = validateTranslation(o, { msg: `X ${tok} Y`, n: 1 });
      expect(dropped.map((p) => [p.kind, p.path])).toEqual([['placeholder-mismatch', '$.msg']]);
      expect(dropped[0].message).toContain(JSON.stringify(tok));
      expect(validateTranslation(o, { msg: `X ${tok} ${tok} ${tok}`, n: 1 })[0].kind).toBe('placeholder-mismatch');
    }
    expect(validateTranslation({ m: '{name} has %d' }, { m: '{nombre} tiene %d' })[0].kind).toBe('placeholder-mismatch');
    expect(validateTranslation({ m: '%s' }, { m: '%d' })[0].kind).toBe('placeholder-mismatch');
  });
  it('dropped placeholder token blocks localizeBuild (synthetic build)', () => {
    const b = writeSynthetic({ strings: { greet: 'Hello {name}, you have %d points' }, format: { indent: 2, eol: '\n', trailing: true, bom: false, asciiEscape: false }, files: [], layout: 'inside' });
    const outDir = fresh('rej-tok');
    expect(() => localizeBuild({ buildDir: b.buildDir, translation: { greet: 'Hola, tienes %d puntos' }, outDir })).toThrow(LocalizeError);
    expect(fs.existsSync(outDir)).toBe(false);
  });
  it('outDir equal to or inside buildDir; non-empty outDir', () => {
    const b = writeSynthetic({ strings: { a: 'x' }, format: { indent: 2, eol: '\n', trailing: false, bom: false, asciiEscape: false }, files: [{ dirs: ['src'], name: 'm.js', data: new Uint8Array([1]) }], layout: 'inside' });
    const before = hashTree(b.buildDir);
    expect(() => localizeBuild({ buildDir: b.buildDir, translation: { a: 'y' }, outDir: b.buildDir })).toThrow(/must not be the build directory or inside it/);
    expect(() => localizeBuild({ buildDir: b.buildDir, translation: { a: 'y' }, outDir: path.join(b.buildDir, 'out', 'es') })).toThrow(/must not be the build directory or inside it/);
    expect(() => localizeBuild({ buildDir: b.buildDir, translation: { a: 'y' }, outDir: path.join(b.buildDir, 'src') })).toThrow(/inside/);
    expect(() => localizeBuild({ buildDir: b.buildDir, translation: { a: 'y' }, outDir: path.dirname(b.buildDir) })).toThrow(/not empty/);
    expect(hashTree(b.buildDir)).toEqual(before);
    // Same for the real reference build (no write happens).
    expect(() => localizeBuild({ buildDir: REFERENCE_BUILD, translation: makeTemplate(readStrings(REFERENCE_BUILD, { stringsPath: REFERENCE_STRINGS }).strings), outDir: path.join(REFERENCE_BUILD, 'es'), stringsPath: REFERENCE_STRINGS })).toThrow(/inside/);
    expect(fs.existsSync(path.join(REFERENCE_BUILD, 'es'))).toBe(false);
  });
  it('whitespace / line-break changes are warnings, not errors', () => {
    const p = validateTranslation({ a: 'Landing speed = ', b: 'Tilt\nRight' }, { a: 'Velocidad de aterrizaje =', b: 'Inclinar a la derecha' });
    expect(p.map((x) => [x.severity, x.kind])).toEqual([['warning', 'edge-whitespace'], ['warning', 'line-count']]);
  });
});

describe('runLocalizeCli', () => {
  async function run(args) {
    const out = [], err = [];
    const l = vi.spyOn(console, 'log').mockImplementation((...a) => { out.push(a.join(' ')); });
    const e = vi.spyOn(console, 'error').mockImplementation((...a) => { err.push(a.join(' ')); });
    try { return { code: await runLocalizeCli(args), out: out.join('\n'), err: err.join('\n') }; } finally { l.mockRestore(); e.mockRestore(); }
  }
  it('--strings-template writes the original strings (byte-identical), with or without a leading "localize"', async () => {
    const t1 = path.join(fresh('tpl'), 'tpl.json');
    expect((await run(['localize', FRESH_BUILD, '--strings-template', t1])).code).toBe(0);
    expect(fs.readFileSync(t1).equals(fs.readFileSync(path.join(FRESH_BUILD, 'strings.json')))).toBe(true);
    const t2 = path.join(fresh('tpl'), 'tpl.json');
    expect((await run([REFERENCE_BUILD, '--strings-template', t2, '--strings', REFERENCE_STRINGS])).code).toBe(0);
    expect(readJson(t2)).toEqual(readJson(REFERENCE_STRINGS));
    expect((await run([REFERENCE_BUILD, '--strings-template', path.join(fresh('tpl'), 'x.json')])).code).toBe(1);
  });
  it('--translation --out localizes (exit 0); invalid translation exits 1 printing each problem', async () => {
    const dir = fresh('cli');
    fs.mkdirSync(dir);
    const good = path.join(dir, 'good.json');
    fs.writeFileSync(good, JSON.stringify({ ...readJson(path.join(FRESH_BUILD, 'strings.json')), heightLabel: 'Altura' }));
    const ok = await run(['localize', FRESH_BUILD, '--translation', good, '--out', path.join(dir, 'out')]);
    expect(ok.code).toBe(0);
    expect(readJson(path.join(dir, 'out', 'strings.json')).heightLabel).toBe('Altura');
    const bad = path.join(dir, 'bad.json');
    const b = readJson(path.join(FRESH_BUILD, 'strings.json'));
    delete b.fuelLabel; b.extra = 'x'; b.scoreLabel = 1;
    fs.writeFileSync(bad, JSON.stringify(b));
    const r = await run([FRESH_BUILD, '--translation', bad, '--out', path.join(dir, 'out2')]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/missing-key at \$\.fuelLabel/);
    expect(r.err).toMatch(/extra-key at \$\.extra/);
    expect(r.err).toMatch(/wrong-type at \$\.scoreLabel/);
    expect(fs.existsSync(path.join(dir, 'out2'))).toBe(false);
    fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json');
    expect((await run([FRESH_BUILD, '--translation', path.join(dir, 'broken.json'), '--out', path.join(dir, 'out3')])).code).toBe(1);
    expect((await run([FRESH_BUILD, '--translation', good, '--out', path.join(FRESH_BUILD, 'es')])).code).toBe(1);
  });
  it('usage errors exit 2', async () => {
    expect((await run([])).code).toBe(2);
    expect((await run(['localize'])).code).toBe(2);
    expect((await run([FRESH_BUILD])).code).toBe(2);
    expect((await run([FRESH_BUILD, '--translation', 'x.json'])).code).toBe(2);
    expect((await run([FRESH_BUILD, '--out', 'x'])).code).toBe(2);
    expect((await run([FRESH_BUILD, '--strings-template', 't.json', '--translation', 'x.json', '--out', 'o'])).code).toBe(2);
    expect((await run([FRESH_BUILD, '--strings-template'])).code).toBe(2);
    expect((await run([FRESH_BUILD, '--bogus', 'x'])).code).toBe(2);
    expect((await run(['a', 'b', '--strings-template', 't.json'])).code).toBe(2);
  });
});

describe('localized builds run in Chromium (slow)', () => {
  let browser;
  beforeAll(async () => { browser = await chromium.launch(); }, 60000);
  afterAll(async () => { if (browser) await browser.close(); });

  async function open(rootDir, url, initScript) {
    const server = await startStaticServer(path.resolve(rootDir), 0);
    const port = server.address().port;
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [], badResponses = [], stringsResponses = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    page.on('requestfailed', (r) => badResponses.push(`failed ${r.url()}`));
    page.on('response', async (r) => {
      const u = new URL(r.url());
      if (r.status() >= 400 && u.pathname !== '/favicon.ico') badResponses.push(`${r.status()} ${r.url()}`);
      if (u.pathname.endsWith('strings.json')) stringsResponses.push({ path: u.pathname, status: r.status(), body: await r.text().catch(() => '') });
    });
    if (initScript) await page.addInitScript(initScript);
    await page.goto(`http://127.0.0.1:${port}${url}`);
    return { page, pageErrors, badResponses, stringsResponses, close: async () => { await context.close(); await stopStaticServer(server); } };
  }

  it('AI-only build: translated label is rendered in the DOM (#height-label)', async () => {
    const MARKER = 'ZQX-LOCALIZED-HEIGHT-7f3';
    const outDir = fresh('br-fresh');
    const t = clone(readStrings(FRESH_BUILD).strings);
    t.heightLabel = MARKER;
    localizeBuild({ buildDir: FRESH_BUILD, translation: t, outDir });
    const r = await open(outDir, '/index.html');
    try {
      await vi.waitFor(async () => expect(await r.page.locator('#height-label').textContent()).toBe(MARKER), { timeout: 20000, interval: 100 });
      expect(await r.page.locator('#height-label').isVisible()).toBe(true);
      expect(await r.page.locator('#thrust-label').textContent()).toBe('Thrust'); // untouched strings still load
      expect(await r.page.getByText(MARKER, { exact: true }).count()).toBe(1);
      await r.page.waitForTimeout(500); // let a few frames run
      expect(r.pageErrors).toEqual([]);
      expect(r.badResponses).toEqual([]);
      expect(r.stringsResponses.map((x) => [x.path, x.status])).toEqual([['/strings.json', 200]]);
      expect(JSON.parse(r.stringsResponses[0].body).heightLabel).toBe(MARKER);
    } finally { await r.close(); }
  }, 60000);

  it('reference rebuild (mirrored layout, canvas text): page fetches ../strings.json and passes the marker to fillText', async () => {
    const MARKER = 'ZQX-LOCALIZED-FUEL-9c1';
    const outDir = fresh('br-ref');
    const t = clone(readStrings(REFERENCE_BUILD, { stringsPath: REFERENCE_STRINGS }).strings);
    t.fuel.value = MARKER;
    const res = localizeBuild({ buildDir: REFERENCE_BUILD, translation: t, outDir, stringsPath: REFERENCE_STRINGS });
    expect(res.outBuildDir).toBe(path.join(outDir, 'lunar-lander'));
    // Records every string drawn on any canvas (all of this build's text is canvas-drawn).
    const hook = () => {
      window.__drawn = [];
      const orig = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) { window.__drawn.push(String(text)); return orig.call(this, text, ...rest); };
    };
    const r = await open(outDir, '/lunar-lander/index.html', hook);
    try {
      await vi.waitFor(async () => expect(await r.page.evaluate(() => !!window.__reanimator)).toBe(true), { timeout: 20000, interval: 100 });
      expect(await r.page.evaluate(() => window.__reanimator.strings.text('fuel'))).toBe(MARKER);
      const drawn = await r.page.evaluate(() => window.__drawn);
      expect(drawn).toContain(MARKER);
      expect(drawn).toContain('altitude(m)'); // untranslated strings still drawn
      expect(drawn).not.toContain('Fuel (kg)');
      expect(r.pageErrors).toEqual([]);
      expect(r.badResponses).toEqual([]);
      expect(r.stringsResponses.map((x) => [x.path, x.status])).toEqual([['/strings.json', 200]]);
      expect(JSON.parse(r.stringsResponses[0].body).fuel.value).toBe(MARKER);
    } finally { await r.close(); }
  }, 60000);
});
