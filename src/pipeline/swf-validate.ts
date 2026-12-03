// Cheap structural check of an uploaded file BEFORE it is handed to the
// convert pipeline (used by the local upload app, src/app/server.ts).
// Pure function: no file system, no network. zlib inflation is bounded so a
// small CWS file cannot expand into gigabytes (zip bomb).
//
// What it checks, in order:
//   1. size limit (default 20 MB of input bytes)
//   2. signature: FWS (uncompressed), CWS (zlib), ZWS (LZMA, rejected: Node
//      has no LZMA decoder, so the body cannot be inspected)
//   3. header: version, declared (uncompressed) file length
//   4. movie header: bit-packed RECT, frame rate, frame count
//   5. top-level tag walk (short/long headers) until the End tag:
//      FileAttributes (69) with the ActionScript3 flag, or any DoABC (72) /
//      DoABC2 (82) tag, means AS3, which the pipeline does not convert.
import { inflateSync, constants as zc } from 'node:zlib';

export const DEFAULT_MAX_SWF_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;

export type SwfValidationCode = 'too-large' | 'not-swf' | 'truncated' | 'unsupported-compression' | 'as3' | 'malformed';

export interface SwfValidationOk {
    ok: true;
    compression: 'none' | 'zlib';
    version: number;
    /** FileLength from the header: the uncompressed size the file claims. */
    declaredLength: number;
    /** Frames per second (8.8 fixed point in the header). */
    frameRate: number;
    frameCount: number;
    /** Stage size in pixels (RECT is in twips, 1/20 px). */
    width: number;
    height: number;
}
export interface SwfValidationError { ok: false; code: SwfValidationCode; message: string }
export type SwfValidationResult = SwfValidationOk | SwfValidationError;

export interface SwfValidateOptions {
    /** Max input size in bytes (default 20 MB). */
    maxBytes?: number;
    /** Max size of the decompressed body of a CWS file (default 64 MB). */
    maxDecompressedBytes?: number;
}

const TAG_END = 0;
const TAG_FILE_ATTRIBUTES = 69;
const TAG_DO_ABC = 72;
const TAG_DO_ABC2 = 82;

const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(n < 1024 * 1024 ? 2 : 1)} MB`;
const fail = (code: SwfValidationCode, message: string): SwfValidationError => ({ ok: false, code, message });

const AS3_MESSAGE = (why: string) =>
    `This SWF uses ActionScript 3 (${why}). Reanimator only converts ActionScript 1/2 movies.`;

export function validateSwf(bytes: Uint8Array, opts: SwfValidateOptions = {}): SwfValidationResult {
    const maxBytes = opts.maxBytes ?? DEFAULT_MAX_SWF_BYTES;
    const maxDecompressed = opts.maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES;

    if (bytes.length > maxBytes) {
        return fail('too-large', `The file is ${mb(bytes.length)}; the limit is ${mb(maxBytes)}.`);
    }
    if (bytes.length === 0) return fail('not-swf', 'The file is empty.');

    const sigLen = Math.min(3, bytes.length);
    const sig = String.fromCharCode(...bytes.subarray(0, sigLen));
    const known = ['FWS', 'CWS', 'ZWS'];
    if (!known.some((k) => k.startsWith(sig))) {
        return fail('not-swf', 'This is not a SWF file (it does not start with the FWS, CWS or ZWS signature).');
    }
    if (bytes.length < 8) {
        return fail('truncated', `The file is only ${bytes.length} bytes, shorter than the 8-byte SWF header.`);
    }
    if (sig === 'ZWS') {
        return fail('unsupported-compression',
            'This SWF is LZMA-compressed (signature ZWS). Node.js has no built-in LZMA decoder, so the file cannot be inspected or converted here. ' +
            'Re-save it uncompressed or zlib-compressed (for example with FFDec) and try again.');
    }

    const version = bytes[3];
    const declaredLength = (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24)) >>> 0;
    if (declaredLength < 8) {
        return fail('malformed', `The SWF header declares a file length of ${declaredLength} bytes, which is smaller than the header itself.`);
    }

    let body: Uint8Array;
    if (sig === 'FWS') {
        body = bytes.subarray(8);
    } else {
        if (declaredLength - 8 > maxDecompressed) {
            return fail('too-large', `The SWF declares an uncompressed size of ${mb(declaredLength)}; the limit is ${mb(maxDecompressed)}.`);
        }
        try {
            // Z_SYNC_FLUSH: a cut-off stream yields what it has instead of
            // throwing, so truncation is reported as such by the checks below.
            body = inflateSync(bytes.subarray(8), { finishFlush: zc.Z_SYNC_FLUSH, maxOutputLength: maxDecompressed });
        } catch (e) {
            if (e instanceof RangeError || (e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') {
                return fail('too-large', `The compressed SWF body expands to more than ${mb(maxDecompressed)}; refusing to decompress it further.`);
            }
            return fail('malformed', 'The SWF says it is zlib-compressed (CWS) but its compressed data is corrupt.');
        }
    }

    const actualLength = 8 + body.length;
    const shortOfDeclared = actualLength < declaredLength;
    const lengthNote = `the header declares ${declaredLength} bytes but only ${actualLength} are present${sig === 'CWS' ? ' after decompression' : ''}`;
    // Bytes past the declared length are not part of the movie (some tools
    // append junk); ignore them rather than reject the file.
    if (!shortOfDeclared) body = body.subarray(0, declaredLength - 8);
    const outOfData = (what: string): SwfValidationError => shortOfDeclared
        ? fail('truncated', `The SWF file ends early while reading ${what}: ${lengthNote}.`)
        : fail('malformed', `The SWF structure is broken: ${what} runs past the end of the file.`);

    // ---- movie header: RECT (5-bit Nbits, then 4 signed Nbits fields) ----
    if (body.length < 1) return outOfData('the stage size (RECT)');
    const nbits = body[0] >>> 3;
    const rectBytes = Math.ceil((5 + 4 * nbits) / 8);
    if (body.length < rectBytes + 4) return outOfData('the movie header (stage size, frame rate, frame count)');
    const readBits = (bitPos: number, n: number): number => {
        let v = 0;
        for (let i = 0; i < n; i++) {
            const p = bitPos + i;
            v = v * 2 + ((body[p >>> 3] >>> (7 - (p & 7))) & 1);
        }
        // sign-extend
        return n > 0 && v >= 2 ** (n - 1) ? v - 2 ** n : v;
    };
    const [xMin, xMax, yMin, yMax] = [0, 1, 2, 3].map((i) => readBits(5 + i * nbits, nbits));
    let pos = rectBytes;
    const frameRate = body[pos + 1] + body[pos] / 256;
    const frameCount = body[pos + 2] | (body[pos + 3] << 8);
    pos += 4;

    // ---- top-level tags ----
    let sawEnd = false;
    let tagIndex = 0;
    while (pos < body.length) {
        if (pos + 2 > body.length) return outOfData(`the header of tag #${tagIndex}`);
        const codeAndLength = body[pos] | (body[pos + 1] << 8);
        pos += 2;
        const code = codeAndLength >>> 6;
        let len = codeAndLength & 0x3f;
        if (len === 0x3f) {
            if (pos + 4 > body.length) return outOfData(`the long length of tag #${tagIndex} (code ${code})`);
            len = (body[pos] | (body[pos + 1] << 8) | (body[pos + 2] << 16) | (body[pos + 3] << 24)) >>> 0;
            pos += 4;
        }
        if (pos + len > body.length) return outOfData(`tag #${tagIndex} (code ${code}, ${len} bytes)`);
        if (code === TAG_FILE_ATTRIBUTES && len >= 1 && (body[pos] & 0x08) !== 0) {
            return fail('as3', AS3_MESSAGE('its FileAttributes tag sets the ActionScript 3 flag'));
        }
        if (code === TAG_DO_ABC || code === TAG_DO_ABC2) {
            return fail('as3', AS3_MESSAGE(`it contains a ${code === TAG_DO_ABC ? 'DoABC' : 'DoABC2'} bytecode tag`));
        }
        pos += len;
        tagIndex++;
        if (code === TAG_END) { sawEnd = true; break; }
    }
    // Ran out of data exactly at a tag boundary without an End tag: only an
    // error if the header promised more bytes than the file has.
    if (!sawEnd && shortOfDeclared) return fail('truncated', `The SWF file ends before its End tag: ${lengthNote}.`);

    return {
        ok: true,
        compression: sig === 'CWS' ? 'zlib' : 'none',
        version,
        declaredLength,
        frameRate,
        frameCount,
        width: (xMax - xMin) / 20,
        height: (yMax - yMin) / 20,
    };
}
