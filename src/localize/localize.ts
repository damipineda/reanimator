// Localization of a static rebuild (Requirement 7, design.md property 4):
// translate the build's single strings file without touching any other
// file. Every non-strings file is copied byte-for-byte; the strings file is
// rewritten IN PLACE (only the changed string literals are replaced), so
// its indentation, column alignment, blank lines, line endings, BOM and
// trailing newline stay exactly as they were. An identity translation
// therefore reproduces the original bytes (and is short-circuited to the
// original bytes anyway).
//
// Two layouts are supported:
//   - strings file inside the build (AI/CLI builds: <build>/strings.json,
//     fetched as 'strings.json');
//   - strings file outside the build (hand-built reference: the page fetches
//     '../strings.json'). The caller passes stringsPath; the output then
//     mirrors the smallest common ancestor of build dir and strings file, so
//     the same relative URL still resolves (outDir/lunar-lander/... plus
//     outDir/strings.json).
import fs from 'node:fs';
import path from 'node:path';

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type JsonObject = { [k: string]: Json };

export class LocalizeError extends Error {
    readonly problems: Problem[];
    constructor(message: string, problems: Problem[] = []) {
        super(message);
        this.name = 'LocalizeError';
        this.problems = problems;
    }
}

// ---------------------------------------------------------------- reading

export interface StringsFile {
    /** Parsed strings object (top level is always a JSON object). */
    strings: JsonObject;
    /** Absolute path of the strings file that was read. */
    stringsPath: string;
    /** Absolute build directory. */
    buildDir: string;
    /** Strings path relative to buildDir, '/'-separated (may start with '../'). */
    relativeToBuild: string;
    /** True when the strings file lives inside buildDir. */
    insideBuild: boolean;
    /** Original bytes of the strings file. */
    raw: Buffer;
}

const BOM = '\uFEFF';

function isInside(child: string, parent: string): boolean {
    const rel = path.relative(parent, child);
    return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function decodeUtf8(raw: Buffer, file: string): string {
    if (raw.length >= 2 && ((raw[0] === 0xff && raw[1] === 0xfe) || (raw[0] === 0xfe && raw[1] === 0xff))) {
        throw new LocalizeError(`${file}: UTF-16 strings files are not supported (expected UTF-8)`);
    }
    try {
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
    } catch {
        throw new LocalizeError(`${file}: not valid UTF-8`);
    }
}

function isPlainObject(v: unknown): v is JsonObject {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Locates and parses a build's strings file. Default: <buildDir>/strings.json.
 * Pass opts.stringsPath when the build loads it from elsewhere (relative paths
 * resolve against the current working directory).
 */
export function readStrings(buildDir: string, opts: { stringsPath?: string } = {}): StringsFile {
    const absBuild = path.resolve(buildDir);
    if (!fs.existsSync(absBuild) || !fs.statSync(absBuild).isDirectory()) {
        throw new LocalizeError(`build directory not found: ${absBuild}`);
    }
    const stringsPath = path.resolve(opts.stringsPath ?? path.join(absBuild, 'strings.json'));
    if (!fs.existsSync(stringsPath) || !fs.statSync(stringsPath).isFile()) {
        throw new LocalizeError(opts.stringsPath
            ? `strings file not found: ${stringsPath}`
            : `no strings.json in ${absBuild}; if the build loads its strings from elsewhere (e.g. the reference rebuild fetches ../strings.json), pass --strings PATH`);
    }
    const raw = fs.readFileSync(stringsPath);
    const text = decodeUtf8(raw, stringsPath);
    let parsed: unknown;
    try {
        parsed = JSON.parse(text.startsWith(BOM) ? text.slice(1) : text);
    } catch (e) {
        throw new LocalizeError(`${stringsPath}: invalid JSON (${(e as Error).message})`);
    }
    if (!isPlainObject(parsed)) throw new LocalizeError(`${stringsPath}: top level must be a JSON object`);
    const rel = path.relative(absBuild, stringsPath);
    if (path.isAbsolute(rel)) throw new LocalizeError(`strings file ${stringsPath} is on a different drive than ${absBuild}`);
    return {
        strings: parsed,
        stringsPath,
        buildDir: absBuild,
        relativeToBuild: rel.split(path.sep).join('/'),
        insideBuild: isInside(stringsPath, absBuild),
        raw,
    };
}

// --------------------------------------------------------------- template

/** Translation template: same keys, order and structure; values are the current text. */
export function makeTemplate(strings: JsonObject): JsonObject {
    return JSON.parse(JSON.stringify(strings)) as JsonObject;
}

// ------------------------------------------------------------- validation

export type ProblemKind =
    | 'missing-key' | 'extra-key' | 'wrong-type' | 'structure' | 'changed-non-string' | 'placeholder-mismatch'
    | 'edge-whitespace' | 'line-count' | 'empty-value';

export interface Problem {
    /** 'error' blocks localizeBuild; 'warning' is reported but allowed. */
    severity: 'error' | 'warning';
    kind: ProblemKind;
    /** Location, e.g. $.altitude.value or $["odd key"][0]. */
    path: string;
    message: string;
}

type Seg = string | number;

export function formatPath(segs: Seg[]): string {
    return '$' + segs.map((s) => typeof s === 'number' ? `[${s}]` : /^[A-Za-z_$][\w$]*$/.test(s) ? `.${s}` : `[${JSON.stringify(s)}]`).join('');
}

// Placeholder / format tokens. Order matters: `${x}` before `{x}`, `{{x}}` before `{x}`.
//   ${expr}           template-literal style
//   {{name}}          mustache/handlebars
//   {name} {0} {0,number}  ICU / .NET / python-format style (simple, non-nested)
//   %s %d %1$s %.2f %@   printf style ('%%' is an escaped percent and is ignored;
//                        a '%' right after a digit is a percentage, not a token:
//                        the reference strings.json contains "100%-confidence")
// None of these occur in the real strings files of this repo (they build
// sentences by concatenation, e.g. landingSpeedEq + speed + ' m/s'); the
// whitespace/line-break warnings below cover that style instead.
const TOKEN_RE = /\$\{[^{}]*\}|\{\{\s*[^{}\s]+\s*\}\}|\{\s*[A-Za-z0-9_.]+\s*(?:,[^{}]*)?\}|%%|(?<!\d)%(?:\d+\$)?[-+0#]*\d*(?:\.\d+)?[sdifuxXeEgGc@]/g;

export function extractTokens(s: string): string[] {
    return (s.match(TOKEN_RE) ?? []).filter((t) => t !== '%%');
}

function multisetDiff(a: string[], b: string[]): string[] {
    const counts = new Map<string, number>();
    for (const t of b) counts.set(t, (counts.get(t) ?? 0) + 1);
    const out: string[] = [];
    for (const t of a) {
        const n = counts.get(t) ?? 0;
        if (n > 0) counts.set(t, n - 1); else out.push(t);
    }
    return out;
}

function typeName(v: unknown): string {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'array';
    return typeof v;
}

const leadWs = (s: string) => (s.match(/^\s*/) as RegExpMatchArray)[0];
const trailWs = (s: string) => (s.match(/\s*$/) as RegExpMatchArray)[0];
const newlines = (s: string) => (s.match(/\r\n|\r|\n/g) ?? []).length;

/**
 * Compares a translation against the original strings object. Errors: missing
 * or extra keys, a string replaced by a non-string, any other structural
 * change (object/array shape, array length), a changed non-string value
 * (numbers, booleans, null are not translatable), and placeholder tokens
 * whose multiset differs. Warnings: changed leading/trailing whitespace
 * (matters for strings concatenated in code), changed number of line breaks
 * (some builds split on '\n'), empty translation of non-empty text.
 */
export function validateTranslation(original: Json, translation: unknown): Problem[] {
    const problems: Problem[] = [];
    const err = (kind: ProblemKind, segs: Seg[], message: string) => problems.push({ severity: 'error', kind, path: formatPath(segs), message });
    const warn = (kind: ProblemKind, segs: Seg[], message: string) => problems.push({ severity: 'warning', kind, path: formatPath(segs), message });

    const walk = (o: Json, t: unknown, segs: Seg[]): void => {
        if (typeof o === 'string') {
            if (typeof t !== 'string') { err('wrong-type', segs, `expected a string, got ${typeName(t)}`); return; }
            const ot = extractTokens(o);
            const tt = extractTokens(t);
            const missing = multisetDiff(ot, tt);
            const extra = multisetDiff(tt, ot);
            if (missing.length || extra.length) {
                err('placeholder-mismatch', segs, [
                    missing.length ? `missing token(s) ${missing.map((x) => JSON.stringify(x)).join(', ')}` : '',
                    extra.length ? `unexpected token(s) ${extra.map((x) => JSON.stringify(x)).join(', ')}` : '',
                ].filter(Boolean).join('; ') + ` (original: ${JSON.stringify(o)})`);
            }
            if (t !== o) {
                if (leadWs(o) !== leadWs(t) || trailWs(o) !== trailWs(t)) {
                    warn('edge-whitespace', segs, `leading/trailing whitespace changed (original ${JSON.stringify(o)}, translation ${JSON.stringify(t)}); code may concatenate this string with other text`);
                }
                if (newlines(o) !== newlines(t)) {
                    warn('line-count', segs, `number of line breaks changed from ${newlines(o)} to ${newlines(t)}`);
                }
                if (o.trim() !== '' && t.trim() === '') warn('empty-value', segs, 'translation is empty');
            }
            return;
        }
        if (Array.isArray(o)) {
            if (!Array.isArray(t)) { err('structure', segs, `expected an array, got ${typeName(t)}`); return; }
            if (t.length !== o.length) err('structure', segs, `array length changed from ${o.length} to ${t.length}`);
            for (let i = 0; i < Math.min(o.length, t.length); i++) walk(o[i], t[i], [...segs, i]);
            return;
        }
        if (isPlainObject(o)) {
            if (!isPlainObject(t)) { err('structure', segs, `expected an object, got ${typeName(t)}`); return; }
            for (const k of Object.keys(o)) {
                if (!Object.prototype.hasOwnProperty.call(t, k)) err('missing-key', [...segs, k], 'key missing from translation');
                else walk(o[k], t[k], [...segs, k]);
            }
            for (const k of Object.keys(t)) {
                if (!Object.prototype.hasOwnProperty.call(o, k)) err('extra-key', [...segs, k], 'key not present in the original strings file');
            }
            return;
        }
        // number | boolean | null: not text, must stay exactly as is.
        if (typeName(t) !== typeName(o)) err('wrong-type', segs, `expected ${typeName(o)}, got ${typeName(t)}`);
        else if (t !== o) err('changed-non-string', segs, `non-text value changed from ${JSON.stringify(o)} to ${JSON.stringify(t)}`);
    };
    walk(original, translation, []);
    return problems;
}

export function deepEqualJson(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqualJson(x, b[i]));
    if (isPlainObject(a)) {
        if (!isPlainObject(b)) return false;
        const ka = Object.keys(a);
        if (ka.length !== Object.keys(b).length) return false;
        return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqualJson(a[k], b[k]));
    }
    return false;
}

// ---------------------------------------------- format-preserving rewrite

/**
 * Spans [start, end) (UTF-16 indices into `text`, quotes included) of every
 * string VALUE literal (not keys), keyed by JSON.stringify(path). Duplicate
 * keys keep the last occurrence, matching JSON.parse.
 */
function stringValueSpans(text: string, offset: number): Map<string, [number, number]> {
    const spans = new Map<string, [number, number]>();
    let i = offset;
    const fail = (): never => { throw new LocalizeError(`internal: unexpected character at offset ${i} while scanning strings file`); };
    const ws = () => { while (i < text.length && ' \t\r\n'.includes(text[i])) i++; };
    const str = (): [number, number] => {
        const s = i;
        if (text[i] !== '"') fail();
        i++;
        while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
        if (i >= text.length) fail();
        i++;
        return [s, i];
    };
    const value = (segs: Seg[]): void => {
        ws();
        const c = text[i];
        if (c === '{') {
            i++; ws();
            if (text[i] === '}') { i++; return; }
            for (;;) {
                ws();
                const [ks, ke] = str();
                const key = JSON.parse(text.slice(ks, ke)) as string;
                ws();
                if (text[i] !== ':') fail();
                i++;
                value([...segs, key]);
                ws();
                if (text[i] === ',') { i++; continue; }
                if (text[i] === '}') { i++; return; }
                fail();
            }
        } else if (c === '[') {
            i++; ws();
            if (text[i] === ']') { i++; return; }
            for (let n = 0; ; n++) {
                value([...segs, n]);
                ws();
                if (text[i] === ',') { i++; continue; }
                if (text[i] === ']') { i++; return; }
                fail();
            }
        } else if (c === '"') {
            spans.set(JSON.stringify(segs), str());
        } else {
            const s = i;
            while (i < text.length && !',]} \t\r\n'.includes(text[i])) i++;
            if (i === s) fail();
        }
    };
    value([]);
    return spans;
}

/**
 * Serializes `translation` using the original file's exact text, replacing
 * only string literals whose value changed. Requires a translation with the
 * same structure (validateTranslation without errors).
 */
export function serializeLike(raw: Buffer, original: Json, translation: Json): Buffer {
    if (deepEqualJson(original, translation)) return Buffer.from(raw);
    const full = decodeUtf8(raw, 'strings file');
    const offset = full.startsWith(BOM) ? 1 : 0;
    const spans = stringValueSpans(full, offset);
    // Keep the file's escaping convention: if it was pure ASCII with \u
    // escapes, escape non-ASCII in new values too; otherwise write raw UTF-8.
    const asciiEscaped = !/[^\x00-\x7f]/.test(full.slice(offset)) && /\\u[0-9a-fA-F]{4}/.test(full);
    const encode = (s: string) => {
        const lit = JSON.stringify(s);
        return asciiEscaped ? lit.replace(/[^\x00-\x7f]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')) : lit;
    };
    const edits: { start: number; end: number; lit: string }[] = [];
    const walk = (o: Json, t: Json, segs: Seg[]) => {
        if (typeof o === 'string') {
            if (o !== t) {
                const span = spans.get(JSON.stringify(segs));
                if (!span) throw new LocalizeError(`internal: no literal found for ${formatPath(segs)}`);
                edits.push({ start: span[0], end: span[1], lit: encode(t as string) });
            }
        } else if (Array.isArray(o)) {
            o.forEach((x, i) => walk(x, (t as Json[])[i], [...segs, i]));
        } else if (isPlainObject(o)) {
            for (const k of Object.keys(o)) walk(o[k], (t as JsonObject)[k], [...segs, k]);
        }
    };
    walk(original, translation, []);
    edits.sort((a, b) => b.start - a.start);
    let out = full;
    for (const e of edits) out = out.slice(0, e.start) + e.lit + out.slice(e.end);
    const reparsed = JSON.parse(out.slice(offset));
    if (!deepEqualJson(reparsed, translation)) throw new LocalizeError('internal: rewritten strings file does not parse back to the translation');
    return Buffer.from(out, 'utf8');
}

// ------------------------------------------------------------ localizeBuild

export interface LocalizeOptions {
    buildDir: string;
    /** Parsed translation (same structure as the strings file). */
    translation: unknown;
    /** Must not exist yet or be an empty directory, and must not be inside buildDir. */
    outDir: string;
    /** Explicit strings file location, e.g. the reference rebuild's ../strings.json. */
    stringsPath?: string;
}

export interface LocalizeResult {
    outDir: string;
    /** Where the localized build's files are (equals outDir unless the strings file is outside the build). */
    outBuildDir: string;
    /** Where the translated strings file was written. */
    outStringsPath: string;
    /** Strings path relative to outBuildDir, as the build loads it (e.g. 'strings.json' or '../strings.json'). */
    stringsRelativeToBuild: string;
    /** True when the strings file is outside the build and a parent layout was mirrored in outDir. */
    mirroredParentLayout: boolean;
    /** Human-readable layout note (always set; explains mirroring when it happened). */
    note: string;
    /** True when the translation deep-equals the original (original bytes written). */
    identity: boolean;
    /** Number of build files copied unchanged (excludes the strings file). */
    filesCopied: number;
    /** Validation warnings (non-blocking). */
    warnings: Problem[];
}

function listFiles(dir: string): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
        for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, ent.name);
            if (ent.isSymbolicLink()) throw new LocalizeError(`refusing to copy symbolic link ${p}`);
            if (ent.isDirectory()) walk(p);
            else if (ent.isFile()) out.push(p);
            else throw new LocalizeError(`refusing to copy special file ${p}`);
        }
    };
    walk(dir);
    return out.sort();
}

function writeNew(dest: string, outDir: string, data: Buffer | null, src?: string) {
    if (!isInside(dest, outDir) || dest === outDir) throw new LocalizeError(`refusing to write outside the output directory: ${dest}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (data) fs.writeFileSync(dest, data, { flag: 'wx' });
    else fs.copyFileSync(src as string, dest, fs.constants.COPYFILE_EXCL);
}

/**
 * Writes a localized copy of a build. Throws LocalizeError (with .problems)
 * if the translation has validation errors or the output location is unsafe;
 * in that case nothing is written.
 */
export function localizeBuild(opts: LocalizeOptions): LocalizeResult {
    const file = readStrings(opts.buildDir, { stringsPath: opts.stringsPath });
    const problems = validateTranslation(file.strings, opts.translation);
    const errors = problems.filter((p) => p.severity === 'error');
    if (errors.length) throw new LocalizeError(`translation rejected: ${errors.length} problem(s)`, problems);
    const translation = opts.translation as JsonObject;

    const outDir = path.resolve(opts.outDir);
    if (isInside(outDir, file.buildDir)) throw new LocalizeError(`output directory ${outDir} must not be the build directory or inside it`);
    if (fs.existsSync(outDir)) {
        if (!fs.statSync(outDir).isDirectory()) throw new LocalizeError(`output path exists and is not a directory: ${outDir}`);
        if (fs.readdirSync(outDir).length) throw new LocalizeError(`output directory is not empty: ${outDir} (choose a new directory; nothing is overwritten)`);
    }

    // Smallest directory containing both the build and the strings file.
    let root = file.buildDir;
    while (!isInside(file.stringsPath, root)) {
        const parent = path.dirname(root);
        if (parent === root) throw new LocalizeError(`no common directory for ${file.buildDir} and ${file.stringsPath}`);
        root = parent;
    }
    const outBuildDir = path.join(outDir, path.relative(root, file.buildDir));
    const outStringsPath = path.join(outDir, path.relative(root, file.stringsPath));

    const identity = deepEqualJson(file.strings, translation);
    const stringsBytes = identity ? file.raw : serializeLike(file.raw, file.strings, translation);

    const files = listFiles(file.buildDir);
    fs.mkdirSync(outDir, { recursive: true });
    let copied = 0;
    for (const src of files) {
        const dest = path.join(outBuildDir, path.relative(file.buildDir, src));
        if (path.relative(src, file.stringsPath) === '') continue; // written below, translated
        writeNew(dest, outDir, null, src);
        copied++;
    }
    writeNew(outStringsPath, outDir, stringsBytes);

    const relOut = path.relative(outDir, outBuildDir).split(path.sep).join('/');
    const note = file.insideBuild
        ? `strings file kept at ${file.relativeToBuild} inside the build`
        : `strings file is outside the build (${file.relativeToBuild} from the build dir), so outDir mirrors its parent layout: build files are in ${relOut}/ and the strings file at ${path.relative(outDir, outStringsPath).split(path.sep).join('/')}; serve outDir as the web root and open ${relOut}/index.html`;
    return {
        outDir,
        outBuildDir,
        outStringsPath,
        stringsRelativeToBuild: file.relativeToBuild,
        mirroredParentLayout: !file.insideBuild,
        note,
        identity,
        filesCopied: copied,
        warnings: problems.filter((p) => p.severity === 'warning'),
    };
}

// --------------------------------------------------------------------- CLI

export const LOCALIZE_USAGE = `Usage:
  reanimator localize <buildDir> --strings-template <out.json> [--strings PATH]
      write a translation template (the current strings, same structure)
  reanimator localize <buildDir> --translation <file.json> --out <dir> [--strings PATH]
      write a localized copy of the build to <dir> (new or empty directory)
Options:
  --strings PATH   strings file location when it is not <buildDir>/strings.json
                   (the reference rebuild loads ../strings.json)
Exit code: 0 = ok, 1 = validation or I/O failure, 2 = usage error.
`;

class UsageError extends Error {}

function printProblems(problems: Problem[]) {
    for (const p of problems) console.error(`${p.severity}: ${p.kind} at ${p.path}: ${p.message}`);
}

/** `localize ...` subcommand. args may start with the literal 'localize'. */
export async function runLocalizeCli(args: string[]): Promise<number> {
    let buildDir: string | undefined;
    let templateOut: string | undefined;
    let translationFile: string | undefined;
    let out: string | undefined;
    let stringsPath: string | undefined;
    const positionals: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        const val = () => {
            const v = args[++i];
            if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} needs a value`);
            return v;
        };
        try {
            if (a === '--help' || a === '-h') { console.log(LOCALIZE_USAGE); return 0; }
            else if (a === '--strings-template') templateOut = val();
            else if (a === '--translation') translationFile = val();
            else if (a === '--out') out = val();
            else if (a === '--strings') stringsPath = val();
            else if (a.startsWith('--')) throw new UsageError(`unknown option ${a}`);
            else positionals.push(a);
        } catch (e) {
            if (e instanceof UsageError) { console.error(`${e.message}\n\n${LOCALIZE_USAGE}`); return 2; }
            throw e;
        }
    }
    if (positionals[0] === 'localize' && positionals.length === 2) positionals.shift();
    if (positionals.length !== 1) { console.error(LOCALIZE_USAGE); return 2; }
    buildDir = positionals[0];
    const templateMode = templateOut !== undefined;
    const translateMode = translationFile !== undefined || out !== undefined;
    if (templateMode === translateMode || (translateMode && (!translationFile || !out))) {
        console.error(LOCALIZE_USAGE);
        return 2;
    }
    try {
        if (templateMode) {
            const file = readStrings(buildDir, { stringsPath });
            const dest = path.resolve(templateOut as string);
            if (fs.existsSync(dest)) { console.error(`refusing to overwrite existing file ${dest}`); return 1; }
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            // Same text as the strings file itself (same formatting), so a
            // translator edits values in a familiar layout.
            fs.writeFileSync(dest, serializeLike(file.raw, file.strings, makeTemplate(file.strings)), { flag: 'wx' });
            console.log(`Template written: ${dest} (from ${file.stringsPath})`);
            return 0;
        }
        let translation: unknown;
        const tPath = path.resolve(translationFile as string);
        try {
            const t = fs.readFileSync(tPath, 'utf8');
            translation = JSON.parse(t.startsWith(BOM) ? t.slice(1) : t);
        } catch (e) {
            console.error(`cannot read translation ${tPath}: ${(e as Error).message}`);
            return 1;
        }
        const r = localizeBuild({ buildDir, translation, outDir: out as string, stringsPath });
        printProblems(r.warnings);
        console.log(`Localized build written: ${r.outBuildDir}`);
        console.log(`  ${r.filesCopied} file(s) copied unchanged; strings: ${r.outStringsPath}${r.identity ? ' (identity translation: original bytes)' : ''}`);
        console.log(`  ${r.note}`);
        return 0;
    } catch (e) {
        if (e instanceof LocalizeError) {
            console.error(e.message);
            printProblems(e.problems);
            return 1;
        }
        console.error(`error: ${(e as Error).message}`);
        return 1;
    }
}
