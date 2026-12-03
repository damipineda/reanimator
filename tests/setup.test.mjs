// Unit tests for the setup script's pure helpers and the FFDec jar lookup in
// src/extract/extract.ts. No network, no Java, no filesystem writes.
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseArgs,
  parseNodeMajor,
  parseJavaVersion,
  sha256Hex,
  sha256Matches,
  formatBytes,
  planSampleDownloads,
  safeTarget,
  commonTopDir,
  LUNAR_LANDER,
  FFDEC,
  RUFFLE,
  SWF_RS_BASE,
} from '../src/setup/setup.mjs';
import {
  resolveFfdecJar,
  ffdecJarCandidates,
  ffdecMissingMessage,
  JAVA_MISSING_MESSAGE,
  LEGACY_FFDEC_JAR,
  extract,
} from '../src/extract/extract.ts';

const ROOT = path.resolve('/repo-root');
const TOOLS_JAR = path.join(ROOT, 'tools', 'ffdec', 'ffdec.jar');

describe('setup: argument and version parsing', () => {
  it('parses --with-lunar-lander and keeps unknown args', () => {
    expect(parseArgs([])).toEqual({ withLunarLander: false, help: false, unknown: [] });
    expect(parseArgs(['--with-lunar-lander', '--x'])).toEqual({ withLunarLander: true, help: false, unknown: ['--x'] });
  });

  it('parses the Node major version', () => {
    expect(parseNodeMajor('v24.22.1')).toBe(24);
    expect(parseNodeMajor('20.0.0')).toBe(20);
    expect(parseNodeMajor('garbage')).toBeNull();
  });

  it('parses modern and legacy `java -version` output', () => {
    const modern = 'openjdk version "21.0.10" 2026-01-20 LTS\nOpenJDK Runtime Environment Temurin-21.0.10+7';
    expect(parseJavaVersion(modern)).toEqual({ version: '21.0.10', major: 21, firstLine: 'openjdk version "21.0.10" 2026-01-20 LTS' });
    expect(parseJavaVersion('java version "1.8.0_301"\nJava(TM) SE')?.major).toBe(8);
    expect(parseJavaVersion('openjdk version "17" 2021-09-14')?.major).toBe(17);
    expect(parseJavaVersion('java: command not found')).toBeNull();
    expect(parseJavaVersion(undefined)).toBeNull();
  });
});

describe('setup: SHA-256 and sizes', () => {
  it('hashes and compares case-insensitively', () => {
    const h = sha256Hex(Buffer.from('abc'));
    expect(h).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Matches(h, h.toUpperCase())).toBe(true);
    expect(sha256Matches(` ${h.toUpperCase()}\n`, h)).toBe(true);
    expect(sha256Matches(h, LUNAR_LANDER.sha256)).toBe(false);
    expect(sha256Matches('', '')).toBe(false); // empty never "matches"
  });

  it('pins well-formed hashes for every pinned download', () => {
    for (const s of [LUNAR_LANDER.sha256, FFDEC.sha256, RUFFLE.sha256]) expect(s).toMatch(/^[0-9a-fA-F]{64}$/);
  });

  it('formats byte counts', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(23557555)).toBe('22.5 MB');
    expect(formatBytes(-1)).toBe('?');
  });
});

describe('setup: path planning', () => {
  it('plans swf-rs downloads into local-samples/swf-rs and skips existing files', () => {
    const existing = new Set([path.join(ROOT, 'local-samples', 'swf-rs', 'DoAction-CS6.swf')]);
    const plan = planSampleDownloads(ROOT, (p) => existing.has(p));
    expect(plan.map((p) => p.name)).toEqual(['DoAction-CS6.swf', 'PlaceObject2-ClipActions-CS6.swf', 'Avm2Dummy.swf', 'LICENSE-MIT.txt']);
    expect(plan.map((p) => p.skip)).toEqual([true, false, false, false]);
    expect(plan[1].url).toBe(`${SWF_RS_BASE}/tests/swfs/PlaceObject2-ClipActions-CS6.swf`);
    expect(plan[3].url).toBe(`${SWF_RS_BASE}/LICENSE-MIT`);
    for (const p of plan) expect(path.dirname(p.dest)).toBe(path.join(ROOT, 'local-samples', 'swf-rs'));
  });

  it('refuses archive entries that escape the destination', () => {
    expect(safeTarget(ROOT, 'lib/a.jar')).toBe(path.join(ROOT, 'lib', 'a.jar'));
    expect(() => safeTarget(ROOT, '../evil')).toThrow(/unsafe/);
    expect(() => safeTarget(ROOT, 'a/../../evil')).toThrow(/unsafe/);
    expect(() => safeTarget(ROOT, '/etc/passwd')).toThrow(/unsafe/);
    expect(() => safeTarget(ROOT, 'C:/x')).toThrow(/unsafe/);
    expect(() => safeTarget(ROOT, '..\\evil')).toThrow(/unsafe/);
  });

  it('strips a single wrapping folder only when the marker is inside it', () => {
    expect(commonTopDir(['ruffle.js', 'a.wasm'], 'ruffle.js')).toBe('');
    expect(commonTopDir(['pkg/', 'pkg/ruffle.js', 'pkg/a.wasm'], 'ruffle.js')).toBe('pkg/');
    expect(commonTopDir(['a/ruffle.js', 'b/x'], 'ruffle.js')).toBe('');
    expect(commonTopDir(['pkg/lib/ruffle.js'], 'ruffle.js')).toBe('');
    expect(commonTopDir([], 'ruffle.js')).toBe('');
  });
});

describe('extract: FFDec jar resolution', () => {
  it('uses FFDEC_JAR_PATH first, then tools/ffdec/ffdec.jar, then the legacy path', () => {
    expect(ffdecJarCandidates({ FFDEC_JAR_PATH: '/x/ffdec.jar' }, ROOT)).toEqual(['/x/ffdec.jar', TOOLS_JAR, LEGACY_FFDEC_JAR]);
    expect(ffdecJarCandidates({}, ROOT)).toEqual([TOOLS_JAR, LEGACY_FFDEC_JAR]);
    expect(ffdecJarCandidates({ FFDEC_JAR_PATH: '  ' }, ROOT)).toEqual([TOOLS_JAR, LEGACY_FFDEC_JAR]);
  });

  it('returns the first candidate that exists', () => {
    const all = () => true;
    expect(resolveFfdecJar({ FFDEC_JAR_PATH: '/x/ffdec.jar' }, all, ROOT).jar).toBe('/x/ffdec.jar');
    expect(resolveFfdecJar({}, all, ROOT).jar).toBe(TOOLS_JAR); // tools/ wins over the legacy path
    expect(resolveFfdecJar({ FFDEC_JAR_PATH: '/missing.jar' }, (p) => p === LEGACY_FFDEC_JAR, ROOT).jar).toBe(LEGACY_FFDEC_JAR);
  });

  it('reports every path tried when nothing exists', () => {
    const r = resolveFfdecJar({ FFDEC_JAR_PATH: '/missing.jar' }, () => false, ROOT);
    expect(r).toEqual({ jar: null, tried: ['/missing.jar', TOOLS_JAR, LEGACY_FFDEC_JAR] });
    const msg = ffdecMissingMessage(r.tried);
    expect(msg).toContain('npm run setup');
    expect(msg).toContain('FFDEC_JAR_PATH');
    expect(msg).toContain(TOOLS_JAR);
    expect(JAVA_MISSING_MESSAGE).toMatch(/Java.*PATH/);
    expect(JAVA_MISSING_MESSAGE).toContain('npm run setup');
  });

  it('defaults to the repo root derived from the module location, not cwd', () => {
    const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    expect(ffdecJarCandidates({})[0]).toBe(path.join(repo, 'tools', 'ffdec', 'ffdec.jar'));
  });

  // Only meaningful on a machine with neither tools/ffdec nor the legacy jar;
  // reported as skipped (not passed) elsewhere.
  it.skipIf(resolveFfdecJar({}).jar !== null)('extract() returns a stage error (no throw) when no jar is found', async () => {
    const saved = process.env.FFDEC_JAR_PATH;
    process.env.FFDEC_JAR_PATH = path.join(ROOT, 'nope.jar');
    try {
      const r = await extract('does-not-matter.swf', path.join(ROOT, 'out'));
      expect(r.ok).toBe(false);
      expect(r.stage).toBe('extract');
      expect(r.reason).toContain('npm run setup');
    } finally {
      if (saved === undefined) delete process.env.FFDEC_JAR_PATH;
      else process.env.FFDEC_JAR_PATH = saved;
    }
  });
});
