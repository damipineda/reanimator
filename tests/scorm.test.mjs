// SCORM 1.2 export (Requirement 8; design.md property 5 "SCORM validity:
// for any set of packaged files, imsmanifest.xml lists exactly those
// files"). Convention checked here: the manifest lists every packaged file
// EXCEPT imsmanifest.xml itself (SCORM practice; the manifest is the package
// description, not a resource file).
//
// Zip bytes are read back with tests/helpers/zip-read.mjs, an independent
// reader that verifies CRCs with node:zlib. The real builds under
// src/rewrite/ are only read, never written.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fc from 'fast-check';
import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createZip, crc32, validateZipPath } from '../src/export/zip.ts';
import { buildScormPackage, exportScorm, runScormCli, scanReferences, tokenizeJs } from '../src/export/scorm.ts';
import { readZip, extractZip } from './helpers/zip-read.mjs';
import { startStaticServer, stopStaticServer } from '../src/verify/static-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..');
const FRESH_BUILD = path.join(REPO, 'src', 'rewrite', 'fresh-session-2026-11-16', 'rewriter-output');
const REFERENCE_BUILD = path.join(REPO, 'src', 'rewrite', 'reference', 'lunar-lander');
const GENERATED = ['imsmanifest.xml', 'scorm-api.js', 'scorm-launch.html'];
const NS_CP = 'http://www.imsproject.org/xsd/imscp_rootv1p1p2';
const NS_ADLCP = 'http://www.adlnet.org/xsd/adlcp_rootv1p2';

let TMP;
beforeAll(() => { TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'reanimator-scorm-')); });
afterAll(() => { if (TMP) fs.rmSync(TMP, { recursive: true, force: true }); });

let dirCounter = 0;
function makeBuild(files) {
  const dir = path.join(TMP, `build-${++dirCounter}`);
  for (const [rel, data] of Object.entries(files)) {
    const abs = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function listDir(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listDir(dir, r)); else out.push(r);
  }
  return out;
}
const xmlUnescape = (s) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_m, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e]);
const manifestHrefs = (xml) => [...xml.matchAll(/<file href="([^"]*)"\/>/g)].map((m) => decodeURIComponent(xmlUnescape(m[1])));
const byteSort = (a) => [...a].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));

/**
 * Minimal XML 1.0 well-formedness check (no DTD support): balanced tags, one
 * root, quoted unique attributes, only valid entity references, no stray
 * '<' or '&'. Returns null when well-formed, else a reason.
 */
function xmlWellFormedError(xml) {
  let s = xml;
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const decl = s.match(/^<\?xml\s[^?]*\?>/);
  if (decl) s = s.slice(decl[0].length);
  const NAME = '[A-Za-z_][\\w.:-]*';
  const badRef = (t) => /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(t);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(s)) return 'invalid XML character';
  const stack = [];
  let roots = 0;
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '<') {
      const j = s.indexOf('<', i);
      const text = s.slice(i, j < 0 ? s.length : j);
      if (badRef(text)) return `bad entity reference in text near ${JSON.stringify(text.slice(0, 40))}`;
      if (!stack.length && text.trim()) return 'text outside the root element';
      if (text.includes('>') && /]]>/.test(text)) return "']]>' in text";
      i = j < 0 ? s.length : j;
      continue;
    }
    if (s.startsWith('<!--', i)) { const j = s.indexOf('-->', i + 4); if (j < 0) return 'unterminated comment'; i = j + 3; continue; }
    if (s.startsWith('<?', i)) { const j = s.indexOf('?>', i + 2); if (j < 0) return 'unterminated PI'; i = j + 2; continue; }
    if (s.startsWith('<![CDATA[', i)) { if (!stack.length) return 'CDATA outside root'; const j = s.indexOf(']]>', i); if (j < 0) return 'unterminated CDATA'; i = j + 3; continue; }
    const close = s.slice(i).match(new RegExp(`^</(${NAME})\\s*>`));
    if (close) {
      if (stack.pop() !== close[1]) return `mismatched </${close[1]}>`;
      i += close[0].length;
      continue;
    }
    const open = s.slice(i).match(new RegExp(`^<(${NAME})((?:\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(/?)>`));
    if (!open) return `malformed tag near ${JSON.stringify(s.slice(i, i + 60))}`;
    const names = new Set();
    for (const a of open[2].matchAll(new RegExp(`(${NAME})\\s*=\\s*("[^"<]*"|'[^'<]*')`, 'g'))) {
      if (names.has(a[1])) return `duplicate attribute ${a[1]}`;
      names.add(a[1]);
      if (badRef(a[2])) return `bad entity reference in attribute ${a[1]}`;
    }
    if (!stack.length) { roots++; if (roots > 1) return 'more than one root element'; }
    if (!open[3]) stack.push(open[1]);
    i += open[0].length;
  }
  if (stack.length) return `unclosed <${stack[stack.length - 1]}>`;
  if (roots !== 1) return 'no root element';
  return null;
}

describe('zip writer', () => {
  it('crc32 matches the standard check value and node:zlib', () => {
    expect(crc32('123456789')).toBe(0xcbf43926);
    const b = Buffer.from('Reanimator \u00e9\u4e2d');
    expect(crc32(b)).toBe(zlib.crc32(b) >>> 0); // node:zlib as an independent oracle
  });

  it('round-trips stored, deflated, empty and UTF-8-named entries', () => {
    const entries = [
      { path: 'empty.txt', data: '' },
      { path: 'text/repeat.txt', data: 'abc'.repeat(1000) },
      { path: 'bin/random.bin', data: Buffer.from(Array.from({ length: 300 }, (_v, i) => (i * 7919) & 0xff)) },
      { path: 'dir/caf\u00e9 \u4e2d.json', data: '{"a":1}' },
    ];
    for (const compression of ['store', 'deflate', 'auto']) {
      const back = readZip(createZip(entries, { compression }));
      expect(back.map((e) => e.name)).toEqual(entries.map((e) => e.path));
      back.forEach((e, k) => expect(e.data.equals(Buffer.from(entries[k].data))).toBe(true));
      if (compression === 'store') expect(back.every((e) => e.method === 0)).toBe(true);
      if (compression === 'deflate') expect(back.every((e) => e.method === 8)).toBe(true);
      expect(back[3].flags & 0x0800).toBe(0x0800); // UTF-8 name flag
      expect(back[0].flags & 0x0800).toBe(0);
      // Fixed DOS timestamp 1980-01-01 00:00 and zero attributes on every entry.
      expect(back.every((e) => e.time === 0 && e.date === 0x21 && e.externalAttrs === 0)).toBe(true);
    }
    const auto = readZip(createZip(entries));
    expect(auto[1].method).toBe(8); // compressible -> deflate
    expect(auto[0].method).toBe(0); // empty -> stored
  });

  it('rejects unsafe and duplicate paths', () => {
    const bad = ['', '../a', 'a/../b', 'a/..', '..', '/abs', '/', 'C:/x', 'c:x', 'a\\b', '\\\\server\\x', 'a//b', './a', 'a/./b', 'a/', 'a\u0000b', 'a\nb'];
    for (const p of bad) {
      expect(() => validateZipPath(p), JSON.stringify(p)).toThrow(/unsafe zip entry path/);
      expect(() => createZip([{ path: p, data: 'x' }]), JSON.stringify(p)).toThrow(/unsafe zip entry path/);
    }
    for (const p of ['a', 'a/b.c', 'src/main.js', 'x y/caf\u00e9.txt', '...dots']) expect(validateZipPath(p)).toBe(p);
    expect(() => createZip([{ path: 'a', data: '1' }, { path: 'a', data: '2' }])).toThrow(/duplicate/);
  });
});

// ---------------------------------------------------------------- property 5

const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const segChars = 'abcdefghijklmnopqrstuvwxyz0123456789-_ .\u00e9\u4e2d&\'#%+'.split('');
const segment = fc.array(fc.constantFrom(...segChars), { minLength: 1, maxLength: 8 }).map((a) => a.join(''))
  .filter((s) => s !== '.' && s !== '..' && !/[ .]$/.test(s) && !WIN_RESERVED.test(s.split('.')[0]));
const ext = fc.constantFrom('.html', '.js', '.css', '.json', '.bin', '.txt', '');
const relPath = fc.tuple(fc.array(segment, { minLength: 0, maxLength: 2 }), segment, ext)
  .map(([dirs, base, e]) => [...dirs, base + e].join('/'))
  .filter((p) => !p.split('/').some((s) => GENERATED.includes(s)));
const content = fc.oneof(
  fc.uint8Array({ maxLength: 600 }).map((u) => Buffer.from(u)),
  fc.fullUnicodeString({ maxLength: 200 }).map((s) => Buffer.from(s, 'utf8')),
  fc.constantFrom('<script src="https://x.example/a.js"></script>', "fetch('../up.json'); import 'bare';", '`${', '/* unterminated', "'\\", 'url(').map((s) => Buffer.from(s)),
);
/** Drops paths that clash on a case-insensitive file system or as file-vs-directory. */
function consistentPaths(paths) {
  const out = [];
  const lower = new Set();
  for (const p of paths) {
    const l = p.toLowerCase();
    if (lower.has(l)) continue;
    const parts = l.split('/');
    const prefixes = parts.slice(0, -1).map((_x, k) => parts.slice(0, k + 1).join('/'));
    if (prefixes.some((d) => lower.has(d))) continue;
    if ([...lower].some((q) => q.startsWith(l + '/'))) continue;
    lower.add(l);
    out.push(p);
  }
  return out;
}
const buildSpec = fc.record({
  files: fc.array(fc.tuple(relPath, content), { maxLength: 12 }),
  index: content,
  title: fc.oneof(fc.string(), fc.fullUnicodeString({ maxLength: 40 }), fc.constantFrom('A & B <c> "d" \'e\'', ']]> &amp; &#x41;')),
});

describe('property 5: imsmanifest.xml lists exactly the packaged files', () => {
  it('for any build: manifest <file href> set == zip entries minus imsmanifest.xml; every entry round-trips', () => {
    fc.assert(
      fc.property(buildSpec, ({ files, index, title }) => {
        const map = new Map(consistentPaths(['index.html', ...files.map(([p]) => p)]).map((p) => [p, Buffer.alloc(0)]));
        for (const [p, data] of files) if (map.has(p)) map.set(p, data);
        map.set('index.html', index);
        const dir = makeBuild(Object.fromEntries(map));
        try {
          const pkg = buildScormPackage({ buildDir: dir, title });
          const entries = readZip(pkg.zip); // verifies CRCs and sizes
          const names = entries.map((e) => e.name);
          expect(names).toEqual(pkg.files);
          expect(names[0]).toBe('imsmanifest.xml');
          expect(new Set(names).size).toBe(names.length);
          // The property: manifest file set == packaged entries other than the manifest.
          const hrefs = manifestHrefs(pkg.manifest);
          expect(new Set(hrefs).size).toBe(hrefs.length);
          expect(byteSort(hrefs)).toEqual(byteSort(names.filter((n) => n !== 'imsmanifest.xml')));
          // Packaged = build files + the two generated runtime files, nothing else.
          expect(byteSort(names)).toEqual(byteSort([...map.keys(), ...GENERATED]));
          for (const [p, data] of map) expect(entries.find((e) => e.name === p).data.equals(data), p).toBe(true);
          expect(entries[0].data.toString('utf8')).toBe(pkg.manifest);
          expect(xmlWellFormedError(pkg.manifest)).toBe(null);
          expect(pkg.manifest).toMatch(/<resource identifier="RES-1" type="webcontent" adlcp:scormtype="sco" href="scorm-launch.html">/);
          const want = title.replace(/\s+/g, ' ').trim();
          const shown = xmlUnescape(pkg.manifest.match(/<title>([^<]*)<\/title>/)[1]);
          if (want && !/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(want)) expect(shown).toBe(want);
          // Build files on disk are untouched.
          expect(byteSort(listDir(dir))).toEqual(byteSort([...map.keys()]));
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }),
      { numRuns: 60 },
    );
  }, 60000);
});

describe('determinism and path safety', () => {
  it('same input -> identical zip bytes, independent of location and mtimes', () => {
    const files = { 'index.html': '<title>T</title><script src="src/a.js"></script>', 'src/a.js': 'console.log(1)'.repeat(50), 'b/c.json': '{}' };
    const d1 = makeBuild(files);
    const d2 = makeBuild(files);
    fs.utimesSync(path.join(d2, 'src', 'a.js'), new Date('2001-02-03T04:05:06Z'), new Date('2001-02-03T04:05:06Z'));
    const a = buildScormPackage({ buildDir: d1, title: 'Same' }).zip;
    const b = buildScormPackage({ buildDir: d1, title: 'Same' }).zip;
    const c = buildScormPackage({ buildDir: d2, title: 'Same' }).zip;
    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(true);
    expect(buildScormPackage({ buildDir: d1, title: 'Different' }).zip.equals(a)).toBe(false);
  });

  it('extraFiles must stay inside the package and not clash', () => {
    const dir = makeBuild({ 'index.html': '<script>fetch("data/strings.json")</script>' });
    const src = path.join(makeBuild({ 'strings.json': '{"k":"v"}' }), 'strings.json');
    for (const bad of ['../strings.json', '/strings.json', 'C:/strings.json', 'a\\b.json', 'a/../../b.json']) {
      expect(() => buildScormPackage({ buildDir: dir, extraFiles: { [bad]: src } }), bad).toThrow(/unsafe zip entry path/);
    }
    expect(() => buildScormPackage({ buildDir: dir, extraFiles: { 'index.html': src } })).toThrow(/clashes/);
    expect(() => buildScormPackage({ buildDir: dir, extraFiles: { 'scorm-api.js': src } })).toThrow(/generated/);
    expect(() => buildScormPackage({ buildDir: dir, extraFiles: { 'index.html/x': src } })).toThrow(/both a file and a directory/);
    // Without the extra file the fetch is reported missing; with it, clean.
    expect(buildScormPackage({ buildDir: dir }).issues).toMatchObject([{ kind: 'missing', ref: 'data/strings.json', leavesPackage: false }]);
    const ok = buildScormPackage({ buildDir: dir, extraFiles: { 'data/strings.json': src } });
    expect(ok.warnings).toEqual([]);
    expect(manifestHrefs(ok.manifest)).toContain('data/strings.json');
    expect(readZip(ok.zip).find((e) => e.name === 'data/strings.json').data.toString()).toBe('{"k":"v"}');
  });

  it('refuses builds without index.html or with a generated name, and bad identifiers', () => {
    expect(() => buildScormPackage({ buildDir: makeBuild({ 'main.html': 'x' }) })).toThrow(/no index\.html/);
    expect(() => buildScormPackage({ buildDir: path.join(TMP, 'nope') })).toThrow(/not found/);
    for (const name of GENERATED) {
      expect(() => buildScormPackage({ buildDir: makeBuild({ 'index.html': 'x', [name]: 'mine' }) })).toThrow(/refusing to overwrite/);
    }
    const dir = makeBuild({ 'index.html': 'x' });
    expect(() => buildScormPackage({ buildDir: dir, identifier: '1abc' })).toThrow(/NCName/);
    expect(() => buildScormPackage({ buildDir: dir, identifier: 'a"b' })).toThrow(/NCName/);
    expect(buildScormPackage({ buildDir: dir, identifier: 'my.course-1' }).manifest).toContain('<manifest identifier="my.course-1"');
  });
});

describe('offline reference scan', () => {
  it('flags references that leave the package, ignores comments, namespaces, data: and fragments', () => {
    const dir = makeBuild({
      'index.html': [
        '<!doctype html><html><head><title>Scan &amp; test</title>',
        '<!-- <script src="https://commented.example.com/x.js"></script> -->',
        '<link rel="stylesheet" href="https://cdn.example.com/a.css">',
        '<link rel="stylesheet" href="css/site.css">',
        '<script src="//cdn.example.com/lib.js"></script>',
        "<style> body { background: url('img/bg.png'); } .x { background: url(../outside.png) } </style>",
        '</head><body>',
        '<img src="/root.png"><a href="#top">top</a><img src="data:image/png;base64,AAAA">',
        '<svg xmlns="http://www.w3.org/2000/svg"><use xlink:href="#a"/></svg>',
        '<script type="module" src="src/main.js"></script>',
        '<script>const s = "img/bg.png"; fetch("nothere.json");</script>',
        '</body></html>',
      ].join('\n'),
      'css/site.css': '/* url(https://comment.example.com/x.png) */\n@import "../css2/missing.css";\n.a{background:url("../img/bg.png")}',
      'img/bg.png': 'png',
      'strings.json': '{}',
      'src/util.js': 'export const a = 1;',
      'src/worker.js': '',
      'src/main.js': [
        "// fetch('https://comment.example.com/') must not count",
        "/* import x from 'https://comment.example.com/y.js' */",
        "import { a } from './util.js';",
        "import 'https://esm.example.com/dep.js';",
        "const ns = document.createElementNS('http://www.w3.org/2000/svg', 'svg');",
        'const re = /["\']https?:\\/\\/notastring/;',
        'const msg = "see http://docs.example.com/page";',
        "fetch('strings.json');",
        "fetch('../strings.json');",
        "const w = new URL('./worker.js', import.meta.url);",
        'const tpl = `https://api.example.com/${a}/x`;',
        "const div = 6 / 2 / 3; const q = 'm/s';",
        "const arr = Array.from('abc');",
      ].join('\n'),
    });
    const pkg = buildScormPackage({ buildDir: dir });
    const got = pkg.issues.map((i) => `${i.file}:${i.line} ${i.kind} ${i.ref}${i.resolved ? ' -> ' + i.resolved : ''}`);
    expect(got).toEqual([
      'css/site.css:2 missing ../css2/missing.css -> css2/missing.css',
      'index.html:3 external-url https://cdn.example.com/a.css',
      'index.html:5 protocol-relative //cdn.example.com/lib.js',
      'index.html:6 outside-package ../outside.png -> ../outside.png',
      'index.html:8 root-absolute /root.png',
      'index.html:11 missing nothere.json -> nothere.json',
      'src/main.js:4 external-url https://esm.example.com/dep.js',
      'src/main.js:9 outside-package ../strings.json -> ../strings.json',
      'src/main.js:11 external-url https://api.example.com/',
    ]);
    expect(pkg.issues.filter((i) => i.leavesPackage).length).toBe(7);
    expect(pkg.title).toBe('Scan & test');
    expect(pkg.warnings).toContain('src/main.js:9: relative path resolves outside the package: "../strings.json"');
  });

  it('tokenizer survives regexes, nested templates and unterminated input', () => {
    const { strings, code } = tokenizeJs("const a = `x${`y${'z'}`}w`; const r = /'/g; // 'c'\nconst b = 'ok';");
    expect(strings.map((s) => s.value)).toEqual(['x', 'y', 'z', 'ok']);
    expect(code).not.toContain("'c'");
    for (const junk of ['`${', '/*', "'\\", '/[', '}}}`', '${}']) expect(() => tokenizeJs(junk)).not.toThrow();
    expect(scanReferences(new Map([['a.js', Buffer.from([0xff, 0xfe, 0x00, 0x27])]]))).toEqual([]);
  });
});

describe('real builds (read-only)', () => {
  it('AI-only fresh-session rebuild: expected file list, complete manifest, no warnings', () => {
    const before = listDir(FRESH_BUILD).map((f) => [f, fs.readFileSync(path.join(FRESH_BUILD, f))]);
    const pkg = buildScormPackage({ buildDir: FRESH_BUILD });
    expect(pkg.files).toEqual([
      'imsmanifest.xml', 'assumptions.json', 'index.html', 'scorm-api.js', 'scorm-launch.html',
      'src/clock.js', 'src/main.js', 'src/physics.js', 'src/render.js', 'strings.json',
    ]);
    expect(pkg.warnings).toEqual([]);
    expect(pkg.issues).toEqual([]);
    expect(pkg.title).toBe('Lunar Lander (PhET) \u2014 HTML5 rebuild');
    expect(pkg.identifier).toMatch(/^REANIMATOR-[0-9A-F]{16}$/);
    const m = pkg.manifest;
    expect(xmlWellFormedError(m)).toBe(null);
    expect(m).toContain(`xmlns="${NS_CP}"`);
    expect(m).toContain(`xmlns:adlcp="${NS_ADLCP}"`);
    expect(m).toContain('<schema>ADL SCORM</schema>');
    expect(m).toContain('<schemaversion>1.2</schemaversion>');
    expect(m.match(/<organization /g)).toHaveLength(1);
    expect(m.match(/<item /g)).toHaveLength(1);
    expect(m.match(/<resource /g)).toHaveLength(1);
    expect(m).toContain('<organizations default="ORG-1">');
    expect(m).toContain('<item identifier="ITEM-1" identifierref="RES-1" isvisible="true">');
    expect(m).toContain('adlcp:scormtype="sco" href="scorm-launch.html"');
    expect(manifestHrefs(m)).toEqual(pkg.files.slice(1).sort());
    const entries = readZip(pkg.zip);
    for (const [f, data] of before) expect(entries.find((e) => e.name === f).data.equals(data), f).toBe(true);
    // The build directory itself is unchanged.
    expect(listDir(FRESH_BUILD).map((f) => [f, fs.readFileSync(path.join(FRESH_BUILD, f))])).toEqual(before);
  });

  it('hand-built reference rebuild: truthfully reports ../strings.json leaving the package', () => {
    const pkg = buildScormPackage({ buildDir: REFERENCE_BUILD });
    expect(pkg.warnings).toEqual([
      'src/physics.test.mjs:7: bare module specifier (a browser cannot load it without an import map): "vitest"',
      'src/score.test.mjs:3: bare module specifier (a browser cannot load it without an import map): "vitest"',
      'src/strings.js:20: relative path resolves outside the package: "../strings.json"',
    ]);
    expect(pkg.issues.filter((i) => i.leavesPackage)).toEqual([
      { file: 'src/strings.js', line: 20, ref: '../strings.json', kind: 'outside-package', resolved: '../strings.json', leavesPackage: true },
    ]);
    expect(pkg.files).not.toContain('strings.json');
    expect(pkg.files).not.toContain('../strings.json');
  });
});

describe('CLI export-scorm', () => {
  const capture = () => {
    const out = [];
    const err = vi.spyOn(console, 'error').mockImplementation((...a) => { out.push(a.join(' ')); });
    const log = vi.spyOn(console, 'log').mockImplementation((...a) => { out.push(a.join(' ')); });
    return { out, restore: () => { err.mockRestore(); log.mockRestore(); } };
  };

  it('usage errors exit 2', async () => {
    const c = capture();
    try {
      expect(await runScormCli([])).toBe(2);
      expect(await runScormCli(['export-scorm'])).toBe(2);
      expect(await runScormCli([FRESH_BUILD])).toBe(2);
      expect(await runScormCli([FRESH_BUILD, '--out'])).toBe(2);
      expect(await runScormCli([FRESH_BUILD, '--out', '--title', 'x'])).toBe(2);
      expect(await runScormCli([FRESH_BUILD, '--out', path.join(TMP, 'u.zip'), 'extra'])).toBe(2);
      expect(await runScormCli([FRESH_BUILD, '--bogus'])).toBe(2);
      expect(await runScormCli(['--help'])).toBe(0);
      expect(fs.existsSync(path.join(TMP, 'u.zip'))).toBe(false);
    } finally { c.restore(); }
  });

  it('fresh rebuild -> 0 and writes the same bytes as buildScormPackage', async () => {
    const out = path.join(TMP, 'cli', 'fresh.zip');
    const c = capture();
    let code;
    try { code = await runScormCli(['export-scorm', FRESH_BUILD, '--out', out]); } finally { c.restore(); }
    expect(code).toBe(0);
    expect(fs.readFileSync(out).equals(buildScormPackage({ buildDir: FRESH_BUILD }).zip)).toBe(true);
    expect(c.out.join('\n')).not.toMatch(/warning/);
    const titled = path.join(TMP, 'cli', 'titled.zip');
    const c2 = capture();
    try { expect(await runScormCli([FRESH_BUILD, '--out', titled, '--title', 'Mond & Landung'])).toBe(0); } finally { c2.restore(); }
    expect(readZip(fs.readFileSync(titled))[0].data.toString()).toContain('<title>Mond &amp; Landung</title>');
  });

  it('reference rebuild -> prints the warnings and exits 1 without writing; --allow-external writes', async () => {
    const out = path.join(TMP, 'cli', 'reference.zip');
    const c = capture();
    let code;
    try { code = await runScormCli([REFERENCE_BUILD, '--out', out]); } finally { c.restore(); }
    expect(code).toBe(1);
    expect(fs.existsSync(out)).toBe(false);
    const text = c.out.join('\n');
    expect(text).toContain('warning: src/strings.js:20: relative path resolves outside the package: "../strings.json"');
    expect(text).toMatch(/1 reference\(s\) leave the package/);
    const c2 = capture();
    try { code = await runScormCli([REFERENCE_BUILD, '--out', out, '--allow-external']); } finally { c2.restore(); }
    expect(code).toBe(0);
    expect(readZip(fs.readFileSync(out)).map((e) => e.name)).toContain('src/strings.js');
  });

  it('failures exit 1: missing build dir, output inside the build dir', async () => {
    const copy = makeBuild({ 'index.html': '<title>x</title>' });
    const c = capture();
    try {
      expect(await runScormCli([path.join(TMP, 'missing-dir'), '--out', path.join(TMP, 'm.zip')])).toBe(1);
      expect(await runScormCli([copy, '--out', path.join(copy, 'pkg.zip')])).toBe(1);
    } finally { c.restore(); }
    expect(fs.existsSync(path.join(copy, 'pkg.zip'))).toBe(false);
    await expect(exportScorm({ buildDir: copy, outFile: path.join(copy, 'sub', 'p.zip') })).rejects.toThrow(/inside the build directory/);
    const r = await exportScorm({ buildDir: copy, outFile: path.join(TMP, 'api', 'p.zip'), title: 'API' });
    expect(r).toMatchObject({ files: ['imsmanifest.xml', 'index.html', 'scorm-api.js', 'scorm-launch.html'], warnings: [] });
    expect(fs.statSync(r.outFile).size).toBe(r.bytes);
  });
});

// ------------------------------------------------------------- offline run

describe('package runs offline in Chromium (slow)', () => {
  let browser, server, origin, pkg;
  beforeAll(async () => {
    pkg = buildScormPackage({ buildDir: FRESH_BUILD });
    const root = path.join(TMP, 'served');
    extractZip(pkg.zip, path.join(root, 'pkg'));
    // A stand-in LMS page: the SCO runs in a child frame, the API lives in the parent.
    fs.writeFileSync(path.join(root, 'lms-host.html'),
      '<!doctype html><html><body style="margin:0"><iframe id="sco" src="pkg/scorm-launch.html" style="border:0;width:820px;height:640px"></iframe></body></html>');
    server = await startStaticServer(root, 0);
    origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
  }, 60000);
  afterAll(async () => {
    if (browser) await browser.close();
    if (server) await stopStaticServer(server);
  });

  async function open({ withApi, url }) {
    const context = await browser.newContext({ viewport: { width: 820, height: 640 } });
    const blocked = [], failed = [], pageErrors = [], consoleErrors = [];
    await context.route('**/*', (route) => {
      const u = route.request().url();
      if (u.startsWith(origin + '/')) return route.continue();
      blocked.push(u);
      return route.abort();
    });
    if (withApi) {
      await context.addInitScript(() => {
        if (window !== window.top) return; // the API lives only in the top (LMS) window
        const calls = [];
        const data = { 'cmi.core.lesson_status': 'not attempted' };
        window.__scormCalls = calls;
        window.API = {
          LMSInitialize: (a) => { calls.push(['LMSInitialize', String(a)]); return 'true'; },
          LMSFinish: (a) => { calls.push(['LMSFinish', String(a)]); return 'true'; },
          LMSGetValue: (k) => { calls.push(['LMSGetValue', String(k)]); return data[k] ?? ''; },
          LMSSetValue: (k, v) => { calls.push(['LMSSetValue', String(k), String(v)]); data[k] = String(v); return 'true'; },
          LMSCommit: (a) => { calls.push(['LMSCommit', String(a)]); return 'true'; },
          LMSGetLastError: () => '0',
          LMSGetErrorString: () => '',
          LMSGetDiagnostic: () => '',
        };
      });
    }
    const page = await context.newPage();
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('response', (r) => { if (r.status() >= 400 && !/favicon\.ico$/.test(r.url())) failed.push(`${r.status()} ${r.url()}`); });
    page.on('requestfailed', (r) => { if (!blocked.includes(r.url())) failed.push(`failed ${r.url()}`); });
    await page.goto(origin + url);
    // The unchanged build index.html rendered inside the launch page's iframe.
    const target = url.includes('lms-host') ? page.frameLocator('#sco').frameLocator('#reanimator-content') : page.frameLocator('#reanimator-content');
    await vi.waitFor(async () => expect(await target.locator('#height-label').textContent({ timeout: 2000 })).toBe('Height'), { timeout: 20000, interval: 100 });
    return { context, page, blocked, failed, pageErrors, consoleErrors };
  }

  it('scorm-launch.html with window.API: loads the build iframe, Initialize + completed + Commit, nothing external', async () => {
    const r = await open({ withApi: true, url: '/pkg/scorm-launch.html' });
    try {
      await r.page.waitForTimeout(500);
      const calls = await r.page.evaluate(() => window.__scormCalls);
      expect(calls[0]).toEqual(['LMSInitialize', '']);
      expect(calls).toContainEqual(['LMSSetValue', 'cmi.core.lesson_status', 'completed']);
      expect(calls).toContainEqual(['LMSCommit', '']);
      expect(calls.filter((c) => c[0] === 'LMSInitialize')).toHaveLength(1);
      expect(await r.page.evaluate(() => window.ReanimatorScorm)).toMatchObject({ connected: true, initialized: true, lessonStatus: 'completed', lastError: null });
      const frameUrl = r.page.frames().map((f) => f.url()).find((u) => u.endsWith('/pkg/index.html'));
      expect(frameUrl).toBe(`${origin}/pkg/index.html`);
      const box = await r.page.locator('#reanimator-content').boundingBox();
      expect(box).toMatchObject({ x: 0, y: 0, width: 820, height: 640 });
      // Manifest parsed by the browser's XML parser.
      const parsed = await r.page.evaluate(([xml, cp, adl]) => {
        const d = new DOMParser().parseFromString(xml, 'application/xml');
        const res = d.getElementsByTagNameNS(cp, 'resource')[0];
        return {
          errors: d.getElementsByTagName('parsererror').length,
          root: `${d.documentElement.namespaceURI} ${d.documentElement.localName}`,
          organizations: d.getElementsByTagNameNS(cp, 'organization').length,
          scormtype: res && res.getAttributeNS(adl, 'scormtype'),
          href: res && res.getAttribute('href'),
          files: [...d.getElementsByTagNameNS(cp, 'file')].map((f) => f.getAttribute('href')),
        };
      }, [pkg.manifest, NS_CP, NS_ADLCP]);
      expect(parsed).toEqual({
        errors: 0, root: `${NS_CP} manifest`, organizations: 1, scormtype: 'sco', href: 'scorm-launch.html',
        files: pkg.files.filter((f) => f !== 'imsmanifest.xml'),
      });
      expect(r.pageErrors).toEqual([]);
      expect(r.consoleErrors).toEqual([]);
      expect(r.blocked).toEqual([]);
      expect(r.failed).toEqual([]);
    } finally { await r.context.close(); }
  }, 60000);

  it('inside an LMS-style parent frame: finds the parent API and calls LMSFinish once on unload', async () => {
    const r = await open({ withApi: true, url: '/lms-host.html' });
    try {
      await vi.waitFor(async () => expect(await r.page.evaluate(() => window.__scormCalls.length)).toBeGreaterThan(2), { timeout: 10000, interval: 100 });
      await r.page.evaluate(() => document.getElementById('sco').remove());
      await vi.waitFor(async () => expect(await r.page.evaluate(() => window.__scormCalls.filter((c) => c[0] === 'LMSFinish').length)).toBe(1), { timeout: 10000, interval: 100 });
      const calls = await r.page.evaluate(() => window.__scormCalls);
      const names = calls.map((c) => c[0]);
      expect(names[0]).toBe('LMSInitialize');
      expect(names[names.length - 1]).toBe('LMSFinish');
      expect(names.filter((n) => n === 'LMSFinish')).toHaveLength(1);
      const st = calls.find((c) => c[0] === 'LMSSetValue' && c[1] === 'cmi.core.session_time');
      expect(st[2]).toMatch(/^\d{2,4}:\d{2}:\d{2}\.\d{2}$/);
      expect(r.pageErrors).toEqual([]);
      expect(r.blocked).toEqual([]);
      expect(r.failed).toEqual([]);
    } finally { await r.context.close(); }
  }, 60000);

  it('standalone (no LMS API): runs, reports not connected, unload does not throw', async () => {
    const r = await open({ withApi: false, url: '/pkg/scorm-launch.html' });
    try {
      expect(await r.page.evaluate(() => window.ReanimatorScorm)).toMatchObject({ connected: false, initialized: false, finished: false, lastError: null });
      await r.page.goto('about:blank');
      expect(r.pageErrors).toEqual([]);
      expect(r.consoleErrors).toEqual([]);
      expect(r.blocked).toEqual([]);
      expect(r.failed).toEqual([]);
    } finally { await r.context.close(); }
  }, 60000);
});
