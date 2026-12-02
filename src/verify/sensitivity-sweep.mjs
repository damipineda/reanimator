// Burn-timing sensitivity of the `soft-landing` scenario (deterministic, no browser).
//
// Why this exists: the verifier compares ONE landing speed per run, and the scripted
// "suicide burn" is built to arrive at the ground with almost zero speed, so its outcome is
// extremely sensitive to WHEN the burn starts. This script quantifies that with the
// hand-built physics.js on fixed ticks, varying ONLY the burn start time. It answers one
// question: can our ~50 ms timing jitter (see the report's noise-floor section) by itself
// move the landing speed by as much as the gap that failed the strict check? It does not
// say anything about the original's physics, which cannot be simulated here.
//
// Usage: node src/verify/sensitivity-sweep.mjs
import { createInitialState } from '../rewrite/reference/lunar-lander/src/state.js';
import { evolveOneTimeStep, increaseThrust } from '../rewrite/reference/lunar-lander/src/physics.js';

/** The scripted burn: `presses` Up-arrow presses, `pressGapS` apart, starting at burnStartS. */
export function simulateBurn({ burnStartS, tickS = 0.04, presses = 7, pressGapS = 0.02, horizonS = 24 }) {
  let s = createInitialState();
  let t = 0;
  let n = 0;
  while (t < horizonS) {
    while (n < presses && t >= burnStartS + n * pressGapS) {
      s = increaseThrust(s);
      n++;
    }
    s = evolveOneTimeStep(s, tickS);
    t += tickS;
    if (s.crashState !== 'inFlight') return { landed: true, speed: s.landingSpeed, state: s.crashState };
  }
  return { landed: false, altitudeM: s.pos.y, verticalSpeed: s.velocity.y };
}

/** Least-squares slope of y on x (NaN-safe: returns null for < 2 points). */
function lsSlope(xs, ys) {
  const n = xs.length;
  if (n < 2) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  return den === 0 ? null : num / den;
}

/** Sweep the burn start over [fromS, toS] in stepS steps (integer-indexed: no float drift). */
export function sweepBurnStart({ fromS = 3.5, toS = 4.1, stepS = 0.01, tickS = 0.04 } = {}) {
  const n = Math.round((toS - fromS) / stepS) + 1;
  const variants = [];
  for (let i = 0; i < n; i++) {
    const burnStartS = Math.round((fromS + i * stepS) * 1000) / 1000;
    variants.push({ burnStartS, ...simulateBurn({ burnStartS, tickS }) });
  }
  const landed = variants.filter((v) => v.landed);
  const speeds = landed.map((v) => v.speed);
  const firstLanding = landed.length ? landed[0].burnStartS : null; // smallest burn start that still touches down
  // Slope over the window around the scripted timing (3.70-3.82 s). A median of consecutive 10 ms
  // differences would be misleading here: with fixed ticks, a 10 ms shift often does not change which
  // tick the burn lands on, so most single steps are exactly 0 (quantization), not 'insensitive'.
  const win = landed.filter((v) => v.burnStartS >= 3.7 && v.burnStartS <= 3.82);
  const slopePerS = lsSlope(win.map((v) => v.burnStartS), win.map((v) => v.speed));
  return {
    tickS,
    variants: variants.length,
    landed: landed.length,
    soft: landed.filter((v) => v.state === 'softLanded').length,
    hard: landed.filter((v) => v.state === 'hardLanded').length,
    crash: landed.filter((v) => v.state === 'crashLanded').length,
    neverLanded: variants.length - landed.length,
    minSpeed: speeds.length ? Math.min(...speeds) : null,
    maxSpeed: speeds.length ? Math.max(...speeds) : null,
    thresholdS: firstLanding,
    /** landing-speed change per 10 ms of burn timing (least-squares slope, burn starts 3.70-3.82 s) */
    slopePer10msNearScript: slopePerS === null ? null : slopePerS * 0.01,
    detail: [3.7, 3.74, 3.78, 3.82].map((b) => ({ burnStartS: b, ...simulateBurn({ burnStartS: b, tickS }) })),
  };
}

/** The three tick sizes used everywhere (40 ms is the SWF's own physics interval; +/-12% as a robustness check). */
export function defaultSweeps() {
  return [0.035, 0.04, 0.045].map((tickS) => sweepBurnStart({ tickS }));
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  for (const r of defaultSweeps()) {
    console.log(
      `tick ${r.tickS}s: ${r.variants} burn starts 3.50-4.10 s -> landed ${r.landed} (soft ${r.soft}, hard ${r.hard}, crash ${r.crash}), ` +
        `never landed in 24 s: ${r.neverLanded}; landing speed ${r.minSpeed?.toFixed(2)}-${r.maxSpeed?.toFixed(2)} m/s; ` +
        `earliest burn that still lands: ${r.thresholdS} s; slope near the script (burn 3.70-3.82 s) ${r.slopePer10msNearScript?.toFixed(3)} m/s per 10 ms`
    );
  }
  const d = sweepBurnStart().detail;
  console.log('detail (tick 0.04): ' + d.map((x) => `${x.burnStartS}s -> ${x.landed ? x.speed.toFixed(2) + ' m/s ' + x.state : 'never lands (y=' + x.altitudeM.toFixed(1) + ' m)'}`).join(' | '));
}
