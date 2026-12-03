// Tiny ZIP reader for tests, written independently of src/export/zip.ts so
// the writer is checked against a second implementation: parses the end
// record and the central directory, cross-checks every local header,
// inflates deflated entries with node:zlib and verifies sizes and CRC-32
// (node:zlib's crc32, not the writer's). Throws on anything inconsistent.
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;

/** @returns {{name: string, data: Buffer, method: number, flags: number, crc: number, compressedSize: number, time: number, date: number, externalAttrs: number}[]} in central-directory order */
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === SIG_END) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('no end-of-central-directory record');
  const count = buf.readUInt16LE(eocd + 10);
  if (buf.readUInt16LE(eocd + 8) !== count) throw new Error('entry counts disagree');
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const commentLen = buf.readUInt16LE(eocd + 20);
  if (cdOffset + cdSize !== eocd) throw new Error(`central directory ends at ${cdOffset + cdSize}, end record at ${eocd}`);
  if (eocd + 22 + commentLen !== buf.length) throw new Error('trailing bytes after end record');

  const entries = [];
  let p = cdOffset;
  let expectedLocal = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== SIG_CENTRAL) throw new Error(`bad central header signature at ${p}`);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const time = buf.readUInt16LE(p + 12);
    const date = buf.readUInt16LE(p + 14);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const externalAttrs = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    const nameBytes = buf.subarray(p + 46, p + 46 + nlen);
    const name = nameBytes.toString(flags & 0x0800 ? 'utf8' : 'latin1');
    p += 46 + nlen + xlen + clen;

    if (localOffset !== expectedLocal) throw new Error(`${name}: local header at ${localOffset}, expected ${expectedLocal}`);
    if (buf.readUInt32LE(localOffset) !== SIG_LOCAL) throw new Error(`${name}: bad local header signature`);
    const lflags = buf.readUInt16LE(localOffset + 6);
    const lmethod = buf.readUInt16LE(localOffset + 8);
    const lcrc = buf.readUInt32LE(localOffset + 14);
    const lcsize = buf.readUInt32LE(localOffset + 18);
    const lusize = buf.readUInt32LE(localOffset + 22);
    const lnlen = buf.readUInt16LE(localOffset + 26);
    const lxlen = buf.readUInt16LE(localOffset + 28);
    if (lflags !== flags || lmethod !== method || lcrc !== crc || lcsize !== csize || lusize !== usize) throw new Error(`${name}: local and central headers disagree`);
    if (!buf.subarray(localOffset + 30, localOffset + 30 + lnlen).equals(nameBytes)) throw new Error(`${name}: local name differs`);
    const start = localOffset + 30 + lnlen + lxlen;
    const raw = buf.subarray(start, start + csize);
    expectedLocal = start + csize;

    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`${name}: unsupported method ${method}`);
    if (method === 0 && csize !== usize) throw new Error(`${name}: stored entry with csize != usize`);
    if (data.length !== usize) throw new Error(`${name}: size ${data.length} != ${usize}`);
    const actual = zlib.crc32(data) >>> 0;
    if (actual !== crc) throw new Error(`${name}: CRC ${actual.toString(16)} != ${crc.toString(16)}`);
    entries.push({ name, data, method, flags, crc, compressedSize: csize, time, date, externalAttrs });
  }
  if (expectedLocal !== cdOffset) throw new Error(`gap or overlap between entries and central directory (${expectedLocal} vs ${cdOffset})`);
  if (p !== cdOffset + cdSize) throw new Error('central directory size mismatch');
  return entries;
}

/** Extracts into destDir, refusing any entry that would land outside it. Returns the entry names. */
export function extractZip(buf, destDir) {
  const root = path.resolve(destDir);
  const names = [];
  for (const e of readZip(buf)) {
    const target = path.resolve(root, ...e.name.split('/'));
    if (!target.startsWith(root + path.sep)) throw new Error(`zip-slip: ${e.name}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, e.data);
    names.push(e.name);
  }
  return names;
}
