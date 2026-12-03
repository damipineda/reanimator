// SCORM 1.2 export (Requirement 8, design property 5). Deterministic, no LLM.
//
// Package layout (zip root):
//   imsmanifest.xml     generated, first entry
//   scorm-api.js        generated: finds the LMS API, Initialize/SetValue/Commit/Finish
//   scorm-launch.html   generated: the SCO launch file; loads scorm-api.js and shows
//                       the build's own index.html, unchanged, in a full-size iframe
//   <every file of the build directory, recursively, byte-for-byte>
//   <optional extraFiles>
//
// The manifest lists every packaged file EXCEPT imsmanifest.xml itself (SCORM
// practice: the manifest describes the content, it is not a resource file).
// Build files are never modified; a build that already contains one of the
// three generated names is rejected rather than overwritten.
//
// Offline check: packaged HTML/JS/CSS are scanned (heuristically, see
// scanReferences) for references that leave the package. They are reported
// as `issues` / `warnings`; the CLI refuses to write the zip when any of them
// leaves the package unless --allow-external is given.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createZip, validateZipPath } from './zip.js';

export const MANIFEST_NAME = 'imsmanifest.xml';
export const LAUNCH_NAME = 'scorm-launch.html';
export const API_SHIM_NAME = 'scorm-api.js';
const RESERVED = new Set([MANIFEST_NAME, LAUNCH_NAME, API_SHIM_NAME]);
const BUILD_ENTRY = 'index.html';

export type ReferenceIssueKind =
    | 'external-url' // http(s)://, ws://, ftp:// ... leaves the package
    | 'protocol-relative' // //host/x leaves the package
    | 'root-absolute' // /x resolves against the LMS server root, not the package
    | 'outside-package' // ../x climbing above the package root
    | 'missing' // stays inside the package but no such file is packaged
    | 'bare-specifier'; // import 'vitest': not loadable by a browser without an import map

export interface ReferenceIssue {
    /** Package path of the file containing the reference. */
    file: string;
    line: number;
    /** The reference exactly as written (after string/entity unescaping). */
    ref: string;
    kind: ReferenceIssueKind;
    /** Package-relative resolution, for 'outside-package' and 'missing'. */
    resolved?: string;
    /** True for the kinds that make the package depend on something outside it. */
    leavesPackage: boolean;
}

export interface BuildScormOptions {
    buildDir: string;
    /** Course/item title. Default: the build index.html <title>, else the directory name. */
    title?: string;
    /** Manifest identifier (an XML NCName). Default: derived from the package content hash. */
    identifier?: string;
    /** Extra package path -> source file on disk (e.g. a strings.json kept outside the build dir). */
    extraFiles?: Record<string, string>;
}

export interface ScormPackage {
    zip: Buffer;
    /** Every zip entry path, in archive order (imsmanifest.xml first, then sorted). */
    files: string[];
    manifest: string;
    warnings: string[];
    issues: ReferenceIssue[];
    identifier: string;
    title: string;
}

// ---------------------------------------------------------------- helpers

const LEAVES: Record<ReferenceIssueKind, boolean> = {
    'external-url': true,
    'protocol-relative': true,
    'root-absolute': true,
    'outside-package': true,
    missing: false,
    'bare-specifier': false,
};

const KIND_TEXT: Record<ReferenceIssueKind, string> = {
    'external-url': 'external URL (leaves the package)',
    'protocol-relative': 'protocol-relative URL (leaves the package)',
    'root-absolute': 'root-absolute path (resolves against the LMS server root, outside the package)',
    'outside-package': 'relative path resolves outside the package',
    missing: 'referenced file is not in the package',
    'bare-specifier': 'bare module specifier (a browser cannot load it without an import map)',
};

export function formatIssue(i: ReferenceIssue): string {
    const res = i.resolved !== undefined && i.resolved !== i.ref ? ` (resolves to ${i.resolved})` : '';
    return `${i.file}:${i.line}: ${KIND_TEXT[i.kind]}: ${JSON.stringify(i.ref)}${res}`;
}

/** Byte-order (not locale) comparison, so sorting is identical on every machine. */
function cmp(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

// Characters allowed by XML 1.0; everything else (incl. lone surrogates) is dropped.
const XML_INVALID = /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu;

export function xmlEscape(s: string): string {
    return s
        .replace(XML_INVALID, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/** Package path -> manifest href (each segment percent-encoded; xs:anyURI-safe). */
export function pathToHref(p: string): string {
    return p.split('/').map((s) => encodeURIComponent(s)).join('/');
}

function decodeEntities(s: string): string {
    return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
        const k = e.toLowerCase();
        if (k === 'amp') return '&';
        if (k === 'lt') return '<';
        if (k === 'gt') return '>';
        if (k === 'quot') return '"';
        if (k === 'apos') return "'";
        const cp = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    });
}

function lineIndex(text: string): (offset: number) => number {
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    return (offset) => {
        let lo = 0, hi = starts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
        }
        return lo + 1;
    };
}

/** Replaces [from, to) with spaces, keeping newlines so offsets and line numbers survive. */
function blank(chars: string[], from: number, to: number): void {
    for (let i = from; i < to; i++) if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
}

// ------------------------------------------------------- reference scanning

interface JsString { value: string; start: number; end: number; dynamic: boolean }

const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

function unescapeJs(raw: string): string {
    return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/g, (_m, e: string) => {
        if (e[0] === 'u' && e[1] === '{') return String.fromCodePoint(Math.min(parseInt(e.slice(2, -1), 16), 0x10ffff));
        if (e[0] === 'u' && e.length === 5) return String.fromCharCode(parseInt(e.slice(1), 16));
        if (e[0] === 'x' && e.length === 3) return String.fromCharCode(parseInt(e.slice(1), 16));
        if (e === 'n') return '\n';
        if (e === 't') return '\t';
        if (e === 'r') return '\r';
        if (e === '\n' || e === '\r\n' || e === '\r') return '';
        return e;
    });
}

/**
 * Small JS tokenizer: returns the string/template literals and the source
 * with comments blanked out. Handles regex literals with a heuristic and
 * nested template expressions; strings stop at a newline, so a misread can
 * only affect one line.
 */
export function tokenizeJs(src: string): { strings: JsString[]; code: string } {
    const chars = src.split('');
    const strings: JsString[] = [];
    const n = src.length;
    const tplStack: number[] = [];
    let depth = 0;
    let lastSig = '';
    let lastWord = '';
    let i = 0;

    const regexAllowed = (): boolean => {
        if (lastSig === '') return true;
        if (lastSig === 'id') return REGEX_KEYWORDS.has(lastWord);
        if (lastSig === 'num' || lastSig === 'str' || lastSig === 're') return false;
        return lastSig !== ')' && lastSig !== ']' && lastSig !== '}';
    };
    // Reads template text from `from`; returns the index after the chunk.
    const readTemplate = (from: number, head: boolean, headStart: number): number => {
        let j = from;
        let raw = '';
        while (j < n) {
            const ch = src[j];
            if (ch === '\\') { raw += src.slice(j, j + 2); j += 2; continue; }
            if (ch === '`') {
                if (head) strings.push({ value: unescapeJs(raw), start: headStart, end: j + 1, dynamic: false });
                lastSig = 'str';
                return j + 1;
            }
            if (ch === '$' && src[j + 1] === '{') {
                if (head) strings.push({ value: unescapeJs(raw), start: headStart, end: j, dynamic: true });
                tplStack.push(depth);
                lastSig = '(';
                return j + 2;
            }
            raw += ch;
            j++;
        }
        return n;
    };

    while (i < n) {
        const c = src[i];
        const d = src[i + 1];
        if (c === '/' && d === '/') {
            const j = src.indexOf('\n', i);
            const e = j < 0 ? n : j;
            blank(chars, i, e);
            i = e;
            continue;
        }
        if (c === '/' && d === '*') {
            const j = src.indexOf('*/', i + 2);
            const e = j < 0 ? n : j + 2;
            blank(chars, i, e);
            i = e;
            continue;
        }
        if (c === '"' || c === "'") {
            let j = i + 1;
            let raw = '';
            while (j < n && src[j] !== c && src[j] !== '\n') {
                if (src[j] === '\\') { raw += src.slice(j, j + 2); j += 2; continue; }
                raw += src[j];
                j++;
            }
            strings.push({ value: unescapeJs(raw), start: i, end: Math.min(j + 1, n), dynamic: false });
            lastSig = 'str';
            i = j + 1;
            continue;
        }
        if (c === '`') { i = readTemplate(i + 1, true, i); continue; }
        if (c === '/' && regexAllowed()) {
            let j = i + 1;
            let inClass = false;
            while (j < n && src[j] !== '\n') {
                const ch = src[j];
                if (ch === '\\') { j += 2; continue; }
                if (inClass) { if (ch === ']') inClass = false; } else if (ch === '[') inClass = true; else if (ch === '/') { j++; break; }
                j++;
            }
            while (j < n && /[a-z]/i.test(src[j])) j++;
            lastSig = 're';
            i = j;
            continue;
        }
        if (c === '}' && tplStack.length && depth === tplStack[tplStack.length - 1]) {
            tplStack.pop();
            i = readTemplate(i + 1, false, i);
            continue;
        }
        if (/[A-Za-z_$\u0080-\uffff]/.test(c)) {
            let j = i + 1;
            while (j < n && /[\w$\u0080-\uffff]/.test(src[j])) j++;
            lastWord = src.slice(i, j);
            lastSig = 'id';
            i = j;
            continue;
        }
        if (/[0-9]/.test(c)) {
            let j = i + 1;
            while (j < n && /[\w.]/.test(src[j])) j++;
            lastSig = 'num';
            i = j;
            continue;
        }
        if (c === '{') depth++;
        else if (c === '}') depth--;
        if (!/\s/.test(c)) lastSig = c;
        i++;
    }
    return { strings, code: chars.join('') };
}

// Namespace URIs are identifiers, not network requests.
const NAMESPACE_URIS = new Set([
    'http://www.w3.org/2000/svg',
    'http://www.w3.org/1999/xhtml',
    'http://www.w3.org/1999/xlink',
    'http://www.w3.org/XML/1998/namespace',
    'http://www.w3.org/2000/xmlns/',
    'http://www.w3.org/1998/Math/MathML',
]);
const RESOURCE_EXT = new Set(['json', 'js', 'mjs', 'css', 'html', 'htm', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp',
    'mp3', 'ogg', 'wav', 'm4a', 'aac', 'mp4', 'webm', 'woff', 'woff2', 'ttf', 'otf', 'wasm', 'swf', 'xml', 'txt', 'csv', 'glb', 'gltf']);

interface ScanCtx {
    file: string;
    fileSet: Set<string>;
    dirSet: Set<string>;
    lineAt: (offset: number) => number;
    issues: ReferenceIssue[];
}

/**
 * Classifies one reference. `base` is the package directory it is relative
 * to ('' = package root). `moduleSpecifier` marks ES import specifiers,
 * where a name without ./ ../ / is a bare specifier.
 */
function checkRef(ctx: ScanCtx, rawRef: string, base: string, offset: number, moduleSpecifier = false): void {
    const ref = rawRef.trim();
    if (!ref || ref.startsWith('#') || ref.startsWith('?')) return;
    const push = (kind: ReferenceIssueKind, resolved?: string) =>
        ctx.issues.push({ file: ctx.file, line: ctx.lineAt(offset), ref, kind, ...(resolved !== undefined ? { resolved } : {}), leavesPackage: LEAVES[kind] });
    if (/^(data|blob|about|javascript|mailto|tel):/i.test(ref)) return;
    if (NAMESPACE_URIS.has(ref)) return;
    if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) { push('external-url'); return; }
    if (/^[/\\]{2}/.test(ref)) { push('protocol-relative'); return; }
    if (ref.startsWith('/') || ref.startsWith('\\')) { push('root-absolute'); return; }
    if (moduleSpecifier && !/^\.\.?\//.test(ref)) { push('bare-specifier'); return; }
    let p = ref.replace(/[?#].*$/, '').replace(/\\/g, '/');
    try { p = decodeURIComponent(p); } catch { /* keep as written */ }
    if (!p) return;
    const resolved = path.posix.normalize(path.posix.join(base || '.', p));
    if (resolved === '..' || resolved.startsWith('../')) { push('outside-package', resolved); return; }
    const target = resolved.replace(/\/+$/, '');
    if (target === '.' || ctx.fileSet.has(target) || ctx.dirSet.has(target)) return;
    push('missing', target);
}

function scanJs(ctx: ScanCtx, src: string, offset0: number, moduleBase: string, documentBase: string): void {
    const { strings, code } = tokenizeJs(src);
    for (const s of strings) {
        const v = s.value;
        const at = offset0 + s.start;
        if (s.dynamic) {
            // Only the literal head of `${...}` templates is known.
            if (/^(https?|wss?|ftp):\/\//i.test(v)) checkRef(ctx, v, documentBase, at);
            else if (/^\/\/[\w-]/.test(v)) checkRef(ctx, v, documentBase, at);
            continue;
        }
        const before = code.slice(Math.max(0, s.start - 40), s.start);
        const after = code.slice(s.end, s.end + 60);
        if (/(?:^|[^\w$.])(?:from\s*|import\s*\(?\s*)$/.test(before)) { checkRef(ctx, v, moduleBase, at, true); continue; }
        if (/\bnew\s+URL\s*\(\s*$/.test(before) && /^\s*,\s*import\.meta\.url\b/.test(after)) { checkRef(ctx, v, moduleBase, at); continue; }
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) || /^\/\/[\w-]/.test(v)) { checkRef(ctx, v, documentBase, at); continue; }
        // Other strings: only those that look like a file path. fetch(), new Worker(),
        // el.src = ... resolve against the DOCUMENT (the build's index.html), not the module.
        const m = v.match(/^[^\s'"`<>|*?]+\.([A-Za-z0-9]{1,8})(?:[?#]\S*)?$/);
        if (m && (RESOURCE_EXT.has(m[1].toLowerCase()) || /^(\.\.?\/|\/)/.test(v))) checkRef(ctx, v, documentBase, at);
    }
}

function scanCss(ctx: ScanCtx, src: string, offset0: number, base: string): void {
    const chars = src.split('');
    for (const m of src.matchAll(/\/\*[\s\S]*?(?:\*\/|$)/g)) blank(chars, m.index!, m.index! + m[0].length);
    const css = chars.join('');
    for (const m of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi)) {
        checkRef(ctx, m[1] ?? m[2] ?? m[3] ?? '', base, offset0 + m.index!);
    }
    for (const m of css.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/gi)) {
        checkRef(ctx, m[1] ?? m[2] ?? '', base, offset0 + m.index!);
    }
}

const URL_ATTRS = new Set(['src', 'href', 'poster', 'data', 'action', 'formaction', 'background', 'xlink:href', 'manifest', 'srcset', 'imagesrcset']);

function scanHtml(ctx: ScanCtx, src: string, base: string): void {
    const chars = src.split('');
    for (const m of src.matchAll(/<!--[\s\S]*?(?:-->|$)/g)) blank(chars, m.index!, m.index! + m[0].length);
    let html = chars.join('');
    // Script and style bodies are scanned with their own grammar, then blanked.
    const bodies = chars.slice();
    for (const m of html.matchAll(/(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>|$)/gi)) {
        const bodyStart = m.index! + m[1].length;
        const body = m[3];
        if (m[2].toLowerCase() === 'script') {
            const type = (m[1].match(/\btype\s*=\s*["']?([^"'\s>]+)/i)?.[1] ?? '').toLowerCase();
            const isJs = type === '' || type === 'module' || /javascript|ecmascript/.test(type);
            if (isJs) scanJs(ctx, body, bodyStart, base, base);
        } else {
            scanCss(ctx, body, bodyStart, base);
        }
        blank(bodies, bodyStart, bodyStart + body.length);
    }
    html = bodies.join('');
    for (const tag of html.matchAll(/<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
        const attrsStart = tag.index! + 1 + tag[1].length;
        for (const a of tag[2].matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
            const name = a[1].toLowerCase();
            const value = a[2] ?? a[3] ?? a[4];
            if (value === undefined) continue;
            const at = attrsStart + a.index!;
            const v = decodeEntities(value);
            if (name === 'style') scanCss(ctx, v, at, base);
            else if (name === 'srcset' || name === 'imagesrcset') {
                for (const cand of v.split(',')) checkRef(ctx, cand.trim().split(/\s+/)[0] ?? '', base, at);
            } else if (URL_ATTRS.has(name)) checkRef(ctx, v, base, at);
        }
    }
}

/**
 * Scans packaged HTML/JS/CSS for references that would not resolve inside
 * the package. Heuristic and static: references built at run time from
 * variables are not seen. JS document-relative references (fetch(), etc.)
 * are resolved against `documentDir` (the build's index.html directory).
 */
export function scanReferences(files: Map<string, Buffer>, documentDir = ''): ReferenceIssue[] {
    const fileSet = new Set(files.keys());
    const dirSet = new Set<string>();
    for (const f of fileSet) {
        const parts = f.split('/');
        for (let k = 1; k < parts.length; k++) dirSet.add(parts.slice(0, k).join('/'));
    }
    const issues: ReferenceIssue[] = [];
    for (const [file, data] of files) {
        const ext = path.posix.extname(file).toLowerCase();
        if (!['.html', '.htm', '.xhtml', '.js', '.mjs', '.cjs', '.css'].includes(ext)) continue;
        const text = data.toString('utf8');
        const ctx: ScanCtx = { file, fileSet, dirSet, lineAt: lineIndex(text), issues };
        const dir = path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file);
        if (ext === '.css') scanCss(ctx, text, 0, dir);
        else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') scanJs(ctx, text, 0, dir, documentDir);
        else scanHtml(ctx, text, dir);
    }
    const seen = new Set<string>();
    return issues
        .filter((x) => { const k = `${x.file}\0${x.line}\0${x.kind}\0${x.ref}`; if (seen.has(k)) return false; seen.add(k); return true; })
        .sort((a, b) => cmp(a.file, b.file) || a.line - b.line || cmp(a.ref, b.ref));
}

// ------------------------------------------------------------ generation

/** Generated launch page: the SCO. Shows the unchanged build in a full-size iframe. */
export function launchHtml(title: string): string {
    const t = xmlEscape(title);
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t}</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
  #reanimator-content { display: block; border: 0; width: 100%; height: 100%; }
</style>
<script src="${API_SHIM_NAME}"></script>
</head>
<body>
<iframe id="reanimator-content" src="${BUILD_ENTRY}" title="${t}" allow="fullscreen"></iframe>
</body>
</html>
`;
}

/**
 * Generated SCORM 1.2 runtime shim (ES5, no dependencies).
 *
 * lesson_status choice: Reanimator builds have no assessment and no
 * completion signal, so OPENING the simulation counts as completing it.
 * "completed" is set and committed right after LMSInitialize (not at
 * unload), because LMS windows are often closed without a reliable unload
 * event and the status would then be lost. A status that is already
 * "passed" or "completed" is never overwritten. Session time is reported
 * and LMSFinish is called once, on pagehide/beforeunload.
 * Without an LMS API (standalone, offline) it does nothing.
 */
export function apiShimJs(): string {
    return `/* Reanimator SCORM 1.2 runtime shim (generated by src/export/scorm.ts).
 * Finds the LMS API object (window.API in this window, its parents, or the
 * opener's chain), calls LMSInitialize(""), marks the lesson "completed"
 * (opening the simulation counts as completion; an existing "passed" or
 * "completed" is kept), commits, and calls LMSFinish("") on page unload.
 * Without an LMS it does nothing, so the package also runs standalone.
 * State for debugging: window.ReanimatorScorm. */
(function () {
  'use strict';
  var state = { connected: false, initialized: false, finished: false, lessonStatus: null, lastError: null };
  window.ReanimatorScorm = state;
  var api = null;
  var startedAt = new Date().getTime();

  function scan(win) {
    for (var hops = 0; win && hops < 500; hops++) {
      try {
        var candidate = win.API;
        if (candidate && (typeof candidate === 'object' || typeof candidate === 'function')) return candidate;
      } catch (e) { return null; }
      var parent = null;
      try { parent = win.parent; } catch (e2) { return null; }
      if (!parent || parent === win) return null;
      win = parent;
    }
    return null;
  }
  function findApi() {
    var found = scan(window);
    if (!found) {
      var opener = null;
      try { opener = window.opener; } catch (e) { opener = null; }
      if (opener) found = scan(opener);
    }
    return found;
  }
  function note(where, e) { state.lastError = where + ': ' + (e && e.message ? e.message : String(e)); }
  function lmsError(where) {
    var code = '';
    try { if (typeof api.LMSGetLastError === 'function') code = String(api.LMSGetLastError()); } catch (e) { code = '?'; }
    state.lastError = where + ' failed' + (code ? ' (LMS error ' + code + ')' : '');
  }
  function getValue(key) {
    try { return typeof api.LMSGetValue === 'function' ? String(api.LMSGetValue(key)) : ''; } catch (e) { note('LMSGetValue', e); return ''; }
  }
  function setValue(key, value) {
    try { if (String(api.LMSSetValue(key, value)) !== 'true') lmsError('LMSSetValue ' + key); } catch (e) { note('LMSSetValue', e); }
  }
  function commit() {
    try { if (String(api.LMSCommit('')) !== 'true') lmsError('LMSCommit'); } catch (e) { note('LMSCommit', e); }
  }
  function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }
  function sessionTime() {
    var cs = Math.max(0, Math.floor((new Date().getTime() - startedAt) / 10));
    var h = Math.min(9999, Math.floor(cs / 360000));
    var m = Math.floor(cs / 6000) % 60, s = Math.floor(cs / 100) % 60, c = cs % 100;
    return pad(h, 2) + ':' + pad(m, 2) + ':' + pad(s, 2) + '.' + pad(c, 2);
  }

  function start() {
    api = findApi();
    if (!api) return;
    state.connected = true;
    try {
      if (String(api.LMSInitialize('')) !== 'true') { lmsError('LMSInitialize'); return; }
    } catch (e) { note('LMSInitialize', e); return; }
    state.initialized = true;
    var current = getValue('cmi.core.lesson_status');
    if (current === 'passed' || current === 'completed') {
      state.lessonStatus = current;
    } else {
      setValue('cmi.core.lesson_status', 'completed');
      state.lessonStatus = 'completed';
    }
    commit();
  }
  function finish() {
    if (!state.initialized || state.finished) return;
    state.finished = true;
    setValue('cmi.core.session_time', sessionTime());
    commit();
    try { if (String(api.LMSFinish('')) !== 'true') lmsError('LMSFinish'); } catch (e) { note('LMSFinish', e); }
  }

  start();
  // No 'unload' listener: Chromium blocks it by permissions policy (and logs
  // a console error); pagehide fires on navigation, close and frame removal.
  window.addEventListener('pagehide', finish);
  window.addEventListener('beforeunload', finish);
  // Keyboard-driven simulations need focus inside the iframe.
  function focusContent() {
    var frame = document.getElementById('reanimator-content');
    if (!frame) return;
    frame.addEventListener('load', function () { try { frame.contentWindow.focus(); } catch (e) { /* ignore */ } });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', focusContent); else focusContent();
})();
`;
}

/** SCORM 1.2 imsmanifest.xml: one organization, one item, one SCO resource listing `files`. */
export function buildManifest(opts: { identifier: string; title: string; launch: string; files: string[] }): string {
    const t = xmlEscape(opts.title);
    const fileLines = opts.files.map((f) => `      <file href="${xmlEscape(pathToHref(f))}"/>`).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="${xmlEscape(opts.identifier)}" version="1.0"
          xmlns="http://www.imsproject.org/xsd/imscp_rootv1p1p2"
          xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_rootv1p2">
  <metadata>
    <schema>ADL SCORM</schema>
    <schemaversion>1.2</schemaversion>
  </metadata>
  <organizations default="ORG-1">
    <organization identifier="ORG-1">
      <title>${t}</title>
      <item identifier="ITEM-1" identifierref="RES-1" isvisible="true">
        <title>${t}</title>
      </item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="RES-1" type="webcontent" adlcp:scormtype="sco" href="${xmlEscape(pathToHref(opts.launch))}">
${fileLines}
    </resource>
  </resources>
</manifest>
`;
}

// ------------------------------------------------------------- packaging

function listBuildFiles(buildDir: string, warnings: string[]): string[] {
    const out: string[] = [];
    const walk = (abs: string, rel: string) => {
        const entries = fs.readdirSync(abs, { withFileTypes: true });
        for (const e of entries) {
            const r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isSymbolicLink()) { warnings.push(`${r}: skipped symbolic link (not packaged)`); continue; }
            if (e.isDirectory()) walk(path.join(abs, e.name), r);
            else if (e.isFile()) out.push(r);
        }
    };
    walk(buildDir, '');
    return out.sort(cmp);
}

function titleFromIndex(html: string): string | null {
    const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const t = m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim() : '';
    return t || null;
}

/** Builds the SCORM 1.2 zip in memory. Throws on unusable input (no index.html, unsafe paths, name clashes). */
export function buildScormPackage(opts: BuildScormOptions): ScormPackage {
    const buildDir = path.resolve(opts.buildDir);
    if (!fs.existsSync(buildDir) || !fs.statSync(buildDir).isDirectory()) throw new Error(`build directory not found: ${buildDir}`);
    const warnings: string[] = [];
    const contents = new Map<string, Buffer>();

    for (const rel of listBuildFiles(buildDir, warnings)) {
        validateZipPath(rel);
        if (RESERVED.has(rel)) throw new Error(`build already contains ${rel}; refusing to overwrite a build file with the generated one`);
        contents.set(rel, fs.readFileSync(path.join(buildDir, ...rel.split('/'))));
    }
    if (!contents.has(BUILD_ENTRY)) throw new Error(`build has no ${BUILD_ENTRY} at its root: ${buildDir}`);

    for (const [pkgPath, src] of Object.entries(opts.extraFiles ?? {})) {
        validateZipPath(pkgPath);
        if (RESERVED.has(pkgPath)) throw new Error(`extraFiles cannot replace the generated ${pkgPath}`);
        if (contents.has(pkgPath)) throw new Error(`extraFiles path ${pkgPath} clashes with a build file`);
        const st = fs.statSync(src);
        if (!st.isFile()) throw new Error(`extraFiles source is not a file: ${src}`);
        contents.set(pkgPath, fs.readFileSync(src));
    }
    // A file path must not also be a directory prefix of another (e.g. extra "src" vs "src/main.js").
    for (const p of contents.keys()) {
        const parts = p.split('/');
        for (let k = 1; k < parts.length; k++) {
            const prefix = parts.slice(0, k).join('/');
            if (contents.has(prefix)) throw new Error(`package path ${prefix} is both a file and a directory`);
            if (RESERVED.has(prefix)) throw new Error(`package path ${p} is inside the reserved name ${prefix}`);
        }
    }

    const title = (opts.title ?? '').replace(/\s+/g, ' ').trim()
        || titleFromIndex(contents.get(BUILD_ENTRY)!.toString('utf8'))
        || path.basename(buildDir)
        || 'Reanimator simulation';

    contents.set(API_SHIM_NAME, Buffer.from(apiShimJs(), 'utf8'));
    contents.set(LAUNCH_NAME, Buffer.from(launchHtml(title), 'utf8'));
    const packaged = [...contents.keys()].sort(cmp);

    let identifier = opts.identifier;
    if (identifier === undefined) {
        const h = createHash('sha256');
        h.update(title);
        for (const p of packaged) { h.update('\0' + p + '\0'); h.update(contents.get(p)!); }
        identifier = `REANIMATOR-${h.digest('hex').slice(0, 16).toUpperCase()}`;
    } else if (!/^[A-Za-z_][\w.-]*$/.test(identifier)) {
        throw new Error(`identifier must be an XML NCName (letters, digits, _ . -; not starting with a digit): ${JSON.stringify(identifier)}`);
    }

    const issues = scanReferences(new Map(packaged.map((p) => [p, contents.get(p)!])), '');
    warnings.push(...issues.map(formatIssue));

    const manifest = buildManifest({ identifier, title, launch: LAUNCH_NAME, files: packaged });
    const entries = [{ path: MANIFEST_NAME, data: manifest }, ...packaged.map((p) => ({ path: p, data: contents.get(p)! }))];
    const zip = createZip(entries);
    return { zip, files: entries.map((e) => e.path), manifest, warnings, issues, identifier, title };
}

function isInside(child: string, parent: string): boolean {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Builds the package and writes it to `outFile` (parent dirs created). Always writes; inspect `issues`. */
export async function exportScorm(opts: BuildScormOptions & { outFile: string }): Promise<{ outFile: string; files: string[]; warnings: string[]; issues: ReferenceIssue[]; bytes: number }> {
    const outFile = path.resolve(opts.outFile);
    if (isInside(outFile, path.resolve(opts.buildDir))) throw new Error(`output ${outFile} is inside the build directory; that would modify the build`);
    const pkg = buildScormPackage(opts);
    await fs.promises.mkdir(path.dirname(outFile), { recursive: true });
    const tmp = `${outFile}.tmp-${process.pid}`;
    await fs.promises.writeFile(tmp, pkg.zip);
    await fs.promises.rename(tmp, outFile);
    return { outFile, files: pkg.files, warnings: pkg.warnings, issues: pkg.issues, bytes: pkg.zip.length };
}

export const SCORM_USAGE = `Usage: reanimator export-scorm <buildDir> --out <file.zip> [options]
Packages a static HTML5 build (a directory with index.html) as a SCORM 1.2 zip.
Options:
  --out FILE          zip file to write (required; must not be inside buildDir)
  --title T           course title (default: the build's <title>)
  --identifier ID     manifest identifier (default: derived from the content hash)
  --allow-external    write the package even if it references files outside it
Exit code: 0 = written, 1 = failure (incl. references leaving the package), 2 = usage error.
`;

/** CLI for `export-scorm`. `args` may start with the word "export-scorm" or directly with the arguments. */
export async function runScormCli(args: string[]): Promise<number> {
    const a = args[0] === 'export-scorm' ? args.slice(1) : args.slice();
    let buildDir: string | undefined;
    let outFile: string | undefined;
    let title: string | undefined;
    let identifier: string | undefined;
    let allowExternal = false;
    for (let i = 0; i < a.length; i++) {
        const x = a[i];
        const value = (): string | undefined => {
            const v = a[++i];
            if (v === undefined || v.startsWith('--')) { console.error(`${x} needs a value\n\n${SCORM_USAGE}`); return undefined; }
            return v;
        };
        if (x === '-h' || x === '--help') { console.log(SCORM_USAGE); return 0; }
        else if (x === '--out') { if ((outFile = value()) === undefined) return 2; }
        else if (x === '--title') { if ((title = value()) === undefined) return 2; }
        else if (x === '--identifier') { if ((identifier = value()) === undefined) return 2; }
        else if (x === '--allow-external') allowExternal = true;
        else if (x.startsWith('--')) { console.error(`unknown option ${x}\n\n${SCORM_USAGE}`); return 2; }
        else if (buildDir === undefined) buildDir = x;
        else { console.error(`unexpected argument ${x}\n\n${SCORM_USAGE}`); return 2; }
    }
    if (!buildDir || !outFile) { console.error(SCORM_USAGE); return 2; }

    try {
        const out = path.resolve(outFile);
        if (isInside(out, path.resolve(buildDir))) { console.error(`error: --out ${out} is inside the build directory; that would modify the build`); return 1; }
        const pkg = buildScormPackage({ buildDir, title, identifier });
        for (const w of pkg.warnings) console.error(`warning: ${w}`);
        const leaving = pkg.issues.filter((i) => i.leavesPackage);
        if (leaving.length && !allowExternal) {
            console.error(`error: ${leaving.length} reference(s) leave the package, so it would not run offline. ` +
                'Nothing was written. Fix the build or pass --allow-external.');
            return 1;
        }
        await fs.promises.mkdir(path.dirname(out), { recursive: true });
        const tmp = `${out}.tmp-${process.pid}`;
        await fs.promises.writeFile(tmp, pkg.zip);
        await fs.promises.rename(tmp, out);
        console.log(`SCORM 1.2 package: ${out} (${pkg.zip.length} bytes, ${pkg.files.length} entries, identifier ${pkg.identifier})`);
        return 0;
    } catch (e) {
        console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
    }
}
