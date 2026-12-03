// validateSwf: structural pre-check used by the upload app. All inputs are
// hand-built synthetic SWF byte arrays, except the optional local-only
// lunar-lander.swf check (skipped when the file is not on this machine).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { validateSwf } from '../src/pipeline/swf-validate.ts';

// ---- tiny SWF writer ------------------------------------------------------
function rect(xMin, xMax, yMin, yMax) {
  const vals = [xMin, xMax, yMin, yMax];
  const nbits = 16; // enough for 550x400 px in twips, signed
  const bits = [];
  for (let i = 4; i >= 0; i--) bits.push((nbits >> i) & 1);
  for (const v of vals) {
    const u = v < 0 ? v + 2 ** nbits : v;
    for (let i = nbits - 1; i >= 0; i--) bits.push((u >> i) & 1);
  }
  while (bits.length % 8) bits.push(0);
  const out = new Uint8Array(bits.length / 8);
  bits.forEach((b, i) => { if (b) out[i >> 3] |= 1 << (7 - (i & 7)); });
  return out;
}
function u16(n) { return [n & 0xff, (n >> 8) & 0xff]; }
function u32(n) { return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]; }
function tag(code, payload = [], forceLong = false) {
  const p = Uint8Array.from(payload);
  if (p.length < 63 && !forceLong) return Uint8Array.from([...u16((code << 6) | p.length), ...p]);
  return Uint8Array.from([...u16((code << 6) | 0x3f), ...u32(p.length), ...p]);
}
const concat = (...parts) => Buffer.concat(parts.map((p) => Buffer.from(p)));
const SHOW_FRAME = () => tag(1);
const END = () => tag(0);
const DO_ACTION = () => tag(12, [0x00]); // empty AS1/2 action list

function swf({ sig = 'FWS', version = 8, tags = [DO_ACTION(), SHOW_FRAME(), END()], declaredDelta = 0, frameRate = 24, frames = 1 } = {}) {
  const body = concat(rect(0, 550 * 20, 0, 400 * 20), [0, frameRate], u16(frames), ...tags);
  const declared = 8 + body.length + declaredDelta;
  const header = concat(Buffer.from(sig, 'latin1'), [version], u32(declared));
  return concat(header, sig === 'CWS' ? zlib.deflateSync(body) : body);
}

describe('validateSwf: accepts AS1/2 movies', () => {
  it('uncompressed FWS', () => {
    const b = swf();
    const r = validateSwf(b);
    expect(r).toMatchObject({ ok: true, compression: 'none', version: 8, declaredLength: b.length, frameRate: 24, frameCount: 1, width: 550, height: 400 });
  });

  it('zlib CWS (declared length is the uncompressed size)', () => {
    const plain = swf({ version: 7 });
    const r = validateSwf(swf({ sig: 'CWS', version: 7 }));
    expect(r).toMatchObject({ ok: true, compression: 'zlib', version: 7, declaredLength: plain.length });
  });

  it('long tag headers (payload >= 63 bytes and forced long form)', () => {
    const tags = [tag(12, new Array(200).fill(0)), tag(1, [], true), END()];
    expect(validateSwf(swf({ tags })).ok).toBe(true);
    expect(validateSwf(swf({ sig: 'CWS', tags })).ok).toBe(true);
  });

  it('FileAttributes without the AS3 flag is fine (e.g. UseNetwork only)', () => {
    const r = validateSwf(swf({ tags: [tag(69, [0x01, 0, 0, 0]), DO_ACTION(), SHOW_FRAME(), END()] }));
    expect(r.ok).toBe(true);
  });

  it('trailing bytes after the declared length are ignored', () => {
    const b = concat(swf(), [0xde, 0xad, 0xbe, 0xef]);
    expect(validateSwf(b).ok).toBe(true);
  });

  it('declared length larger than the file but End tag present: accepted (players tolerate it)', () => {
    expect(validateSwf(swf({ declaredDelta: 100 })).ok).toBe(true);
  });
});

describe('validateSwf: rejects with a code and a human message', () => {
  const expectFail = (r, code, re) => {
    expect(r.ok).toBe(false);
    expect(r.code).toBe(code);
    expect(typeof r.message).toBe('string');
    if (re) expect(r.message).toMatch(re);
  };

  it('garbage', () => {
    expectFail(validateSwf(Buffer.from('<html><body>not a movie</body></html>')), 'not-swf', /not a SWF/);
    expectFail(validateSwf(new Uint8Array(0)), 'not-swf', /empty/);
    expectFail(validateSwf(Buffer.from('PK\x03\x04zipzipzip', 'latin1')), 'not-swf');
  });

  it('too short', () => {
    expectFail(validateSwf(Buffer.from('FWS\x08', 'latin1')), 'truncated', /8-byte/);
    expectFail(validateSwf(Buffer.from('FW', 'latin1')), 'truncated');
  });

  it('oversize (custom and default 20 MB limit)', () => {
    expectFail(validateSwf(swf(), { maxBytes: 10 }), 'too-large', /limit/);
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    big.set(Buffer.from('FWS'));
    expectFail(validateSwf(big), 'too-large', /20\.0 MB/);
  });

  it('ZWS (LZMA) is unsupported, without guessing the ActionScript version', () => {
    const b = concat(Buffer.from('ZWS', 'latin1'), [13], u32(1000), new Uint8Array(40));
    const r = validateSwf(b);
    expectFail(r, 'unsupported-compression', /LZMA/);
    expect(r.message).not.toMatch(/ActionScript 3|AS3/);
  });

  it('AS3 via the FileAttributes ActionScript3 flag (0x08)', () => {
    const tags = [tag(69, [0x08, 0, 0, 0]), SHOW_FRAME(), END()];
    expectFail(validateSwf(swf({ version: 10, tags })), 'as3', /ActionScript 3.*FileAttributes/);
    expectFail(validateSwf(swf({ sig: 'CWS', version: 10, tags })), 'as3');
  });

  it('AS3 via DoABC (72) and DoABC2 (82), even without FileAttributes', () => {
    expectFail(validateSwf(swf({ tags: [tag(72, [1, 2, 3]), SHOW_FRAME(), END()] })), 'as3', /DoABC/);
    expectFail(validateSwf(swf({ tags: [tag(82, new Array(100).fill(0)), SHOW_FRAME(), END()] })), 'as3', /DoABC2/);
  });

  it('declared length mismatch: file cut off mid-tag -> truncated, with both sizes in the message', () => {
    const full = swf({ tags: [tag(12, new Array(100).fill(0)), END()] });
    const cut = full.subarray(0, full.length - 40);
    const r = validateSwf(cut);
    expectFail(r, 'truncated', new RegExp(`declares ${full.length} bytes but only ${cut.length}`));
  });

  it('cut off exactly at a tag boundary before End -> truncated', () => {
    const full = swf();
    expectFail(validateSwf(full.subarray(0, full.length - 2)), 'truncated', /End tag/);
  });

  it('tag length running past the end while the declared length matches -> malformed', () => {
    const bad = Uint8Array.from([...u16((12 << 6) | 0x3f), ...u32(5000), 1, 2, 3]);
    expectFail(validateSwf(swf({ tags: [bad] })), 'malformed', /tag #0/);
  });

  it('declared length smaller than the header -> malformed', () => {
    const b = swf();
    b.set(u32(4), 4);
    expectFail(validateSwf(b), 'malformed');
  });

  it('CWS with corrupt zlib data -> malformed', () => {
    const b = concat(Buffer.from('CWS', 'latin1'), [8], u32(100), Buffer.from('this is not zlib data at all'));
    expectFail(validateSwf(b), 'malformed', /corrupt/);
  });

  it('CWS cut off mid-stream -> truncated', () => {
    const tags = [tag(12, Array.from({ length: 3000 }, (_, i) => (i * 7919) & 0xff)), END()];
    const b = swf({ sig: 'CWS', tags });
    expectFail(validateSwf(b.subarray(0, Math.floor(b.length / 2))), 'truncated');
  });

  it('zip-bomb guard: declared or real decompressed size over the cap -> too-large', () => {
    // declared size over the cap: rejected before inflating
    const declared = concat(Buffer.from('CWS', 'latin1'), [8], u32(0xfffffff0), zlib.deflateSync(Buffer.alloc(16)));
    expectFail(validateSwf(declared), 'too-large', /uncompressed size/);
    // declared size small (lies) but the stream expands past the cap
    const bomb = concat(Buffer.from('CWS', 'latin1'), [8], u32(1000), zlib.deflateSync(Buffer.alloc(4 * 1024 * 1024)));
    expect(bomb.length).toBeLessThan(10 * 1024);
    expectFail(validateSwf(bomb, { maxDecompressedBytes: 1024 * 1024 }), 'too-large', /expands/);
  });
});

const LUNAR = path.resolve('local-samples', 'lunar-lander.swf');
describe('validateSwf: real local sample', () => {
  it.skipIf(!fs.existsSync(LUNAR))('local-samples/lunar-lander.swf validates ok', () => {
    const r = validateSwf(fs.readFileSync(LUNAR));
    expect(r.ok, JSON.stringify(r)).toBe(true);
  });
});
