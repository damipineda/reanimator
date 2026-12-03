// Minimal, dependency-free ZIP writer (PKWARE APPNOTE 6.3.x subset) used by
// the SCORM export (Requirement 8). Deliberately small:
//   - methods: 0 (store) and 8 (deflate, via node:zlib deflateRawSync);
//   - no ZIP64 (max 65535 entries, every size and offset < 4 GiB);
//   - no directory entries (directories are implied by file paths);
//   - deterministic: every entry gets the same DOS timestamp
//     (1980-01-01 00:00:00), external attributes 0, no extra fields and no
//     comments, so the same entries in the same order always produce the
//     same bytes (given the same zlib version for deflated entries);
//   - entry names are forward-slash relative paths, UTF-8 (general-purpose
//     flag bit 11 set when a name is not pure ASCII). Absolute paths, drive
//     letters, backslashes, '.'/'..' and empty segments are rejected so an
//     archive written here can never extract outside its target directory.
import { deflateRawSync } from 'node:zlib';

export type ZipCompression = 'store' | 'deflate' | 'auto';

export interface ZipEntryInput {
    /** Forward-slash relative path inside the archive, e.g. `src/main.js`. */
    path: string;
    data: Uint8Array | string;
}

export interface ZipOptions {
    /**
     * `auto` (default): deflate, but store when deflating does not make the
     * entry smaller. `store`: never compress. `deflate`: always deflate.
     */
    compression?: ZipCompression;
    /** zlib level for deflated entries, 0-9 (default 9). */
    level?: number;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const DOS_TIME = 0; // 00:00:00
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
const FLAG_UTF8 = 0x0800;
const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;

const CRC_TABLE: Uint32Array = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

/** CRC-32 (IEEE 802.3, the one ZIP uses). `crc32("123456789") === 0xcbf43926`. */
export function crc32(data: Uint8Array | string): number {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

/**
 * Returns `p` unchanged if it is a safe archive entry name, otherwise throws.
 * Safe = non-empty, relative, forward slashes only, no empty / '.' / '..'
 * segment, no drive letter or ':' (Windows drive / alternate data stream),
 * no control characters, no trailing slash.
 */
export function validateZipPath(p: string): string {
    const fail = (why: string): never => { throw new Error(`unsafe zip entry path ${JSON.stringify(p)}: ${why}`); };
    if (typeof p !== 'string' || p.length === 0) fail('empty');
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(p)) fail('control character');
    if (p.includes('\\')) fail('backslash (use forward slashes)');
    if (p.startsWith('/')) fail('absolute path');
    if (p.includes(':')) fail("':' (drive letter or stream name)");
    for (const seg of p.split('/')) {
        if (seg === '') fail('empty path segment');
        if (seg === '.' || seg === '..') fail(`'${seg}' segment`);
    }
    if (Buffer.byteLength(p, 'utf8') > MAX_U16) fail('name too long');
    return p;
}

interface PreparedEntry {
    name: Buffer;
    flags: number;
    method: 0 | 8;
    crc: number;
    compressed: Buffer;
    size: number;
    offset: number;
}

/** Builds a ZIP archive from `entries`, in the given order. Throws on unsafe or duplicate paths. */
export function createZip(entries: ZipEntryInput[], opts: ZipOptions = {}): Buffer {
    const compression = opts.compression ?? 'auto';
    const level = opts.level ?? 9;
    if (!['store', 'deflate', 'auto'].includes(compression)) throw new Error(`unknown compression ${String(compression)}`);
    if (!Number.isInteger(level) || level < 0 || level > 9) throw new Error(`zlib level must be 0-9, got ${level}`);
    if (entries.length > MAX_U16) throw new Error(`too many entries (${entries.length}); ZIP64 is not supported`);

    const seen = new Set<string>();
    const prepared: PreparedEntry[] = [];
    const chunks: Buffer[] = [];
    let offset = 0;
    for (const e of entries) {
        const p = validateZipPath(e.path);
        if (seen.has(p)) throw new Error(`duplicate zip entry path ${JSON.stringify(p)}`);
        seen.add(p);
        const raw = typeof e.data === 'string' ? Buffer.from(e.data, 'utf8') : Buffer.from(e.data.buffer, e.data.byteOffset, e.data.byteLength);
        if (raw.length > MAX_U32 - 1) throw new Error(`entry ${p} too large; ZIP64 is not supported`);
        let method: 0 | 8 = 0;
        let compressed = raw;
        if (compression !== 'store') {
            const d = deflateRawSync(raw, { level });
            if (compression === 'deflate' || d.length < raw.length) { method = 8; compressed = d; }
        }
        const name = Buffer.from(p, 'utf8');
        const flags = /^[\x20-\x7e]*$/.test(p) ? 0 : FLAG_UTF8;
        const entry: PreparedEntry = { name, flags, method, crc: crc32(raw), compressed, size: raw.length, offset };
        const local = Buffer.alloc(30);
        local.writeUInt32LE(SIG_LOCAL, 0);
        local.writeUInt16LE(method === 8 ? 20 : 10, 4); // version needed to extract
        local.writeUInt16LE(flags, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt16LE(DOS_TIME, 10);
        local.writeUInt16LE(DOS_DATE, 12);
        local.writeUInt32LE(entry.crc, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(name.length, 26);
        local.writeUInt16LE(0, 28); // extra field length
        chunks.push(local, name, compressed);
        offset += local.length + name.length + compressed.length;
        if (offset > MAX_U32) throw new Error('archive larger than 4 GiB; ZIP64 is not supported');
        prepared.push(entry);
    }

    const cdStart = offset;
    for (const e of prepared) {
        const c = Buffer.alloc(46);
        c.writeUInt32LE(SIG_CENTRAL, 0);
        c.writeUInt16LE(20, 4); // version made by: 2.0, host 0 (MS-DOS/FAT attribute model)
        c.writeUInt16LE(e.method === 8 ? 20 : 10, 6);
        c.writeUInt16LE(e.flags, 8);
        c.writeUInt16LE(e.method, 10);
        c.writeUInt16LE(DOS_TIME, 12);
        c.writeUInt16LE(DOS_DATE, 14);
        c.writeUInt32LE(e.crc, 16);
        c.writeUInt32LE(e.compressed.length, 20);
        c.writeUInt32LE(e.size, 24);
        c.writeUInt16LE(e.name.length, 28);
        c.writeUInt16LE(0, 30); // extra
        c.writeUInt16LE(0, 32); // comment
        c.writeUInt16LE(0, 34); // disk number start
        c.writeUInt16LE(0, 36); // internal attributes
        c.writeUInt32LE(0, 38); // external attributes
        c.writeUInt32LE(e.offset, 42);
        chunks.push(c, e.name);
        offset += c.length + e.name.length;
    }
    const cdSize = offset - cdStart;
    if (offset > MAX_U32) throw new Error('archive larger than 4 GiB; ZIP64 is not supported');

    const end = Buffer.alloc(22);
    end.writeUInt32LE(SIG_END, 0);
    end.writeUInt16LE(0, 4); // this disk
    end.writeUInt16LE(0, 6); // disk with central directory
    end.writeUInt16LE(prepared.length, 8);
    end.writeUInt16LE(prepared.length, 10);
    end.writeUInt32LE(cdSize, 12);
    end.writeUInt32LE(cdStart, 16);
    end.writeUInt16LE(0, 20); // comment length
    chunks.push(end);
    return Buffer.concat(chunks);
}
