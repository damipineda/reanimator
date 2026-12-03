// Stage 1: Extractor. Wraps FFDec CLI (tech.md: "JPEXS Free Flash
// Decompiler (FFDec) CLI (requires Java)"). Deterministic, no LLM
// (design.md: "Stages 1, 4 and 5 are deterministic").
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExtractionManifest, StageResult } from '../contracts/types.js';
import { sha256 } from '../cache/cache.js';

const execFileAsync = promisify(execFile);

// Repo root from this module's location (src/extract/extract.ts), not
// process.cwd(), so the CLI and the app find tools/ from any directory.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// FFDec jar lookup order:
//   1. FFDEC_JAR_PATH env (explicit override, CI/other machines)
//   2. <repo>/tools/ffdec/ffdec.jar (installed by `npm run setup`)
//   3. C:\temp\ffdec-cli.jar (legacy path on the original dev machine,
//      confirmed working during Phase 0 - docs/KIRO_NOTES.md)
export const LEGACY_FFDEC_JAR = 'C:\\temp\\ffdec-cli.jar';

export function ffdecJarCandidates(env: NodeJS.ProcessEnv | Record<string, string | undefined>, repoRoot: string = REPO_ROOT): string[] {
    const out: string[] = [];
    const fromEnv = env.FFDEC_JAR_PATH;
    if (fromEnv && fromEnv.trim() !== '') out.push(fromEnv);
    out.push(path.join(repoRoot, 'tools', 'ffdec', 'ffdec.jar'));
    out.push(LEGACY_FFDEC_JAR);
    return out;
}

/** First existing candidate, or jar=null plus every path that was tried. */
export function resolveFfdecJar(
    env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
    existsFn: (p: string) => boolean = existsSync,
    repoRoot: string = REPO_ROOT,
): { jar: string | null; tried: string[] } {
    const tried = ffdecJarCandidates(env, repoRoot);
    for (const p of tried) {
        if (existsFn(p)) return { jar: p, tried };
    }
    return { jar: null, tried };
}

export function ffdecMissingMessage(tried: string[]): string {
    return `FFDec jar not found (tried: ${tried.join(', ')}). Run \`npm run setup\` to download it into tools/ffdec/, or set FFDEC_JAR_PATH to an existing ffdec.jar.`;
}

export const JAVA_MISSING_MESSAGE =
    'Java not found on PATH (`java` could not be started); FFDec needs Java 17+. Install it (e.g. https://adoptium.net), then run `npm run setup` to check.';

function isSpawnEnoent(err: unknown): boolean {
    const e = err as { code?: unknown; syscall?: unknown } | null;
    return !!e && e.code === 'ENOENT' && typeof e.syscall === 'string' && e.syscall.startsWith('spawn');
}

async function walk(dir: string, base: string, out: Array<{ path: string; type: string }>): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            await walk(full, base, out);
        } else {
            const rel = path.relative(base, full).replace(/\\/g, '/');
            out.push({ path: rel, type: path.extname(entry.name).slice(1) || 'unknown' });
        }
    }
}

export async function extract(swfPath: string, outDir: string): Promise<StageResult<ExtractionManifest>> {
    const { jar: FFDEC_JAR, tried } = resolveFfdecJar();
    if (!FFDEC_JAR) {
        return { ok: false, stage: 'extract', reason: ffdecMissingMessage(tried), artifacts: [outDir] };
    }
    try {
        const swfBytes = await readFile(swfPath);
        const hash = sha256(swfBytes);

        const scriptsDir = path.join(outDir, 'scripts');
        const imagesDir = path.join(outDir, 'images');
        const textDir = path.join(outDir, 'text');

        // Req 2.2: if FFDec fails or times out, return the stage error
        // and keep whatever partial exports already happened (FFDec
        // writes incrementally, so partial output on failure is already
        // on disk under outDir).
        await execFileAsync('java', ['-jar', FFDEC_JAR, '-export', 'script', scriptsDir, swfPath], { timeout: 60_000 });
        await execFileAsync('java', ['-jar', FFDEC_JAR, '-export', 'image', imagesDir, swfPath], { timeout: 60_000 });
        await execFileAsync('java', ['-jar', FFDEC_JAR, '-export', 'text', textDir, swfPath], { timeout: 60_000 });

        const files: Array<{ path: string; type: string }> = [];
        for (const dir of [scriptsDir, imagesDir, textDir]) {
            try {
                await stat(dir);
                await walk(dir, outDir, files);
            } catch {
                // that export type produced nothing - not fatal, the SWF
                // may simply have no images/text/scripts of that kind
            }
        }

        const manifest: ExtractionManifest = { sha256: hash, files, scriptsRoot: path.relative(outDir, scriptsDir).replace(/\\/g, '/') };
        return { ok: true, data: manifest };
    } catch (err) {
        return {
            ok: false,
            stage: 'extract',
            reason: isSpawnEnoent(err) ? JAVA_MISSING_MESSAGE : err instanceof Error ? err.message : String(err),
            artifacts: [outDir],
        };
    }
}
