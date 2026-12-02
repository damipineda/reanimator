// Generates the verifier's HTML report from already-saved results
// (work/verify-results/*.json, produced by verify.mjs and
// mutation-test.mjs). Deliberately does NOT embed any screenshot of the
// original SWF: those are renders of a licensed asset whose provenance
// is unconfirmed (see samples/SOURCES.md, docs/KIRO_NOTES.md) and must
// stay out of anything committed - this report shows only derived
// numbers/text, so it is safe to commit under docs/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.join(HERE, '..', '..', 'work', 'verify-results');
const SCENARIOS_DIR = path.join(HERE, '..', '..', 'scenarios', 'lunar-lander');
const ASSUMPTIONS_PATH = path.join(
  HERE, '..', 'rewrite', 'fresh-session-2026-11-16', 'rewriter-output', 'assumptions.json'
);

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmt(n) {
  return n === null || n === undefined || Number.isNaN(n) ? '—' : (typeof n === 'number' ? n.toFixed(3).replace(/\.?0+$/, '') || '0' : n);
}

function statusBadge(status) {
  const color = { PASS: '#1a7f37', FAIL: '#b31d1d', PARTIAL: '#9a6700', NON_COMPARABLE: '#555' }[status] || '#555';
  return `<span style="background:${color};color:#fff;padding:2px 8px;border-radius:4px;font-weight:600;font-size:0.85em;">${esc(status)}</span>`;
}

function twoLevelBadge(label) {
  const color = label === 'MATCH' ? '#1a7f37' : label === 'DIVERGES' ? '#b31d1d' : '#555';
  return `<span style="background:${color};color:#fff;padding:2px 7px;border-radius:4px;font-weight:600;font-size:0.82em;">${esc(label)}</span>`;
}

function classifyOriginalCategory(d) {
  if (!d.originalLandedByEnd) return 'airborne';
  const maxLS = d.original?.landingSpeed?.max;
  if (maxLS === null || maxLS === undefined) return 'landed (speed unreadable)';
  if (maxLS >= 10) return 'crash';
  if (maxLS <= 2) return 'soft';
  return 'hard';
}

function classifyRebuildCategory(crashState) {
  if (crashState === 'softLanded') return 'soft';
  if (crashState === 'hardLanded') return 'hard';
  if (crashState === 'crashLanded') return 'crash';
  return crashState || 'unknown';
}

function keyTimeline(scenario) {
  if (scenario.events.length === 0) return '<em>no input (pure gravity/physics only)</em>';
  return (
    '<table class="mini"><tr><th>t (ms)</th><th>key</th></tr>' +
    scenario.events.map((e) => `<tr><td>${e.t}</td><td>${esc(e.key)}</td></tr>`).join('') +
    '</table>'
  );
}

function scenarioSection(scenario, result) {
  const d = result.detail || {};
  const origLS = d.original?.landingSpeed || {};
  const origRange = d.original?.range || {};
  const origCat = classifyOriginalCategory(d);
  const rebCat = classifyRebuildCategory(d.rebuild?.crashState);
  const categoryLevel = d.categoryMismatch ? 'DIVERGES' : (origCat === rebCat ? 'MATCH' : 'DIVERGES');
  const magnitudeLevel = d.landingSpeedOk === null
    ? 'N/A'
    : (d.landingSpeedOk && d.rangeOk !== false ? 'MATCH' : 'DIVERGES');
  const exactRebuildLS = d.rebuild?.raw?.landingSpeed;
  const rebuildLSDisplay = exactRebuildLS !== undefined && exactRebuildLS !== null
    ? `${fmt(d.rebuild?.landingSpeed)} (${Number(exactRebuildLS).toFixed(2)} exact)`
    : fmt(d.rebuild?.landingSpeed);
  return `
  <section class="scenario">
    <h3>${esc(scenario.id)} ${statusBadge(result.status)}</h3>
    <p>${esc(scenario._description || '')}</p>
    <p><strong>Expected outcome:</strong> ${esc(scenario._expectedOutcome || '')}</p>
    <p>
      <strong>Two-level assessment (strict verdict above unchanged):</strong>
      Outcome category (soft/hard/crash): ${twoLevelBadge(categoryLevel)} (original: <code>${esc(origCat)}</code>, rebuild: <code>${esc(rebCat)}</code>) &nbsp;|&nbsp;
      Magnitude (within original spread &amp; OCR tolerance): ${twoLevelBadge(magnitudeLevel)}
    </p>
    <h4>Scripted key timeline</h4>
    ${keyTimeline(scenario)}
    <h4>Measured: original (${d.original?.runs ?? 0} real runs via Ruffle + OCR) vs. rebuild (exact state)</h4>
    <table>
      <tr><th></th><th>original min</th><th>original max</th><th>original mean</th><th>rebuild</th><th>within spread?</th></tr>
      <tr>
        <td>Landing speed (m/s)</td>
        <td>${fmt(origLS.min)}</td><td>${fmt(origLS.max)}</td><td>${fmt(origLS.mean)}</td>
        <td>${esc(rebuildLSDisplay)}</td>
        <td>${d.landingSpeedOk === null ? 'N/A (OCR unreadable)' : d.landingSpeedOk ? '✓' : '✗'}</td>
      </tr>
      <tr>
        <td>Range / x position (m)</td>
        <td>${fmt(origRange.min)}</td><td>${fmt(origRange.max)}</td><td>${fmt(origRange.mean)}</td>
        <td>${fmt(d.rebuild?.range)}</td>
        <td>${d.rangeOk === null ? 'N/A' : d.rangeOk ? '✓' : '✗'}</td>
      </tr>
      <tr>
        <td>Outcome category</td>
        <td colspan="3">original: <code>${esc(origCat)}</code> (ended by last checkpoint: ${d.originalLandedByEnd ? 'yes' : 'no'})</td>
        <td colspan="2">rebuild: <code>${esc(rebCat)}</code> (<code>${esc(d.rebuild?.crashState ?? '—')}</code>) &mdash; ${twoLevelBadge(categoryLevel)}</td>
      </tr>
      <tr>
        <td>Magnitude match</td>
        <td colspan="5">${twoLevelBadge(magnitudeLevel)} ${scenario.id === 'soft-landing' ? '(original 0.5-1.1 m/s across aligned runs [0.5-1.0 m/s in verify.mjs]; rebuild 0.23 m/s in this run, 0.2-1.1 m/s in earlier runs, no touchdown in 24 s in the latest six - not a stable value)' : ''}</td>
      </tr>
    </table>
    <p class="note"><strong>OCR limits on this scenario:</strong> ${ocrNote(scenario.id, d)}</p>
  </section>`;
}

function ocrNote(id, d) {
  if (id === 'soft-landing') {
    return (
      "VERDICT: FAIL on the strict single-run speed check. The outcome category matches whenever the rebuild lands (both soft). " +
      "This is the only scenario that uses thrust (a scripted 'suicide burn'), and it is the one that " +
      "differs. Original: it lands softly, 0.5-1.1 m/s (0.5 and 1.0 from verify.mjs with one unreadable " +
      "run; 1.0, 0.7 and 1.1 from a separate aligned series). Rebuild: 0.2-1.1 m/s in earlier runs " +
      "(this report's run read 0.23), and in the most recent six runs it did NOT touch down within the " +
      "24 s checkpoint - it hovers just above the ground and drifts up. <strong>We withdraw an earlier " +
      "claim that this gap is a real physics difference.</strong> The scenario is built to arrive at the " +
      "ground with almost no speed, so its outcome depends on exactly when the burn starts. A deterministic " +
      "sweep of the rebuild's own physics (src/verify/sensitivity-sweep.mjs) varying ONLY the burn start " +
      "shows: landing speed rises about 0.09 m/s per 10 ms of burn timing (0.79 m/s at 3.70 s, 1.27 at " +
      "3.74 s, 1.91 at 3.82 s; slope 0.084-0.090 for tick sizes 35/40/45 ms); across burn starts of " +
      "3.50-4.10 s, 17 of 61 never land and the rest land at 0.23-3.33 m/s, and the cut-off is near " +
      "3.67 s. Our timing jitter is about 50 ms (see the noise-floor section), i.e. roughly 0.45 m/s of " +
      "landing-speed uncertainty from timing alone - the same order as the gap that failed the check. " +
      "So this measurement can NOT tell a real difference between the original and the rebuild from " +
      "timing noise. The FAIL stands because the rule was fixed before measuring; the scenario and the " +
      "verdict were deliberately not retuned to make it pass. Earlier statements that the divergence " +
      "'starts when thrust engages at t=3800 ms' are also withdrawn: in the corrected, OCR-decoupled " +
      "series the original and the rebuild agree within about 1 m (32 vs 31.86 m at 5 s, 27 vs 26.85 m " +
      "at 6 s, 22 vs 22.12 m at 7 s)."
    );
  }
  return (
    "altitude/vY/fuel fields were occasionally unreadable (null) in individual OCR reads - the " +
    "original's own display only ever shows 1 decimal place, and Tesseract on a small vector " +
    "font is not 100% reliable (see src/verify/ocr.mjs's header) - but landing speed and range, " +
    "the two fields this report's comparison relies on, read cleanly and consistently across all runs."
  );
}

function mutationSection(mutation) {
  if (!mutation) return '<p><em>Mutation test was not run.</em></p>';
  const verdict = mutation.verifierCaughtIt
    ? statusBadge('PASS') + ' verifier correctly flagged the injected bug'
    : statusBadge('FAIL') + ' verifier did NOT catch the injected bug';
  return `
  <section>
    <p>${verdict}</p>
    <table>
      <tr><th></th><th>Landing speed (m/s)</th><th>Within original's measured spread (${fmt(mutation.originalSpread.min)}-${fmt(mutation.originalSpread.max)})?</th></tr>
      <tr><td>Correct reference build</td><td>${fmt(mutation.correctLandingSpeed)}</td><td>${mutation.correctWithinOriginalSpread ? '✓' : '✗'}</td></tr>
      <tr><td>Mutant (fuel-clamp-ordering bug injected)</td><td>${fmt(mutation.mutantLandingSpeed)}</td><td>${mutation.mutantWithinOriginalSpread ? '✓' : '✗'}</td></tr>
      <tr><td>Difference caused by the bug</td><td colspan="2">${fmt(mutation.deltaFromCorrect)} m/s</td></tr>
    </table>
    <p class="note">
      The injected bug is the EXACT divergence found in the fresh-session Rewriter test
      (docs/KIRO_NOTES.md, finding #1): <code>currentMass</code> is computed AFTER clamping
      <code>remainingFuel</code> to 0 instead of before, so <code>currentMass</code> never dips
      slightly below <code>massEmpty</code> for the one tick fuel runs out. The real effect on
      landing speed is ${fmt(mutation.deltaFromCorrect)} m/s out of a ~${fmt(mutation.correctLandingSpeed)} m/s
      landing - far smaller than the original's own 1-decimal-place display precision, so
      <strong>this specific bug is invisible to this verifier at its current tolerance</strong>,
      honestly reported as a measured limit rather than claimed as a success. The verifier DOES
      catch categorical and constant-level divergences (see the crash-tilt and free-fall
      scenarios above, and the earlier fresh-session finding where a dropped rule broke
      re-ignition-after-landing entirely) - this is reported as the specific, narrower boundary
      of what a screenshot/state-comparison verifier at this tolerance can and cannot detect.
    </p>
  </section>`;
}

function threeWayAlignedSection() {
  return `
    <h3>Final three-way comparison (aligned start)</h3>
    <p>
      Side-by-side summary of all three implementations under the aligned-start protocol.
      Values that were <strong>not measured</strong> under the aligned start are explicitly marked as such
      (their earlier unaligned measurements are shown in parentheses for reference only).
    </p>
    <table>
      <tr>
        <th>Scenario</th>
        <th>Original (aligned start, Ruffle + OCR)</th>
        <th>Hand-built reference (aligned start)</th>
        <th>AI-only rebuild (aligned start)</th>
        <th>Two-level verdict (original vs. hand-built)</th>
      </tr>
      <tr>
        <td><code>free-fall</code></td>
        <td>12.7 m/s, <code>crash</code> (3/3 runs; range 45 m)</td>
        <td>12.7 m/s, <code>crashLanded</code> (range 45 m)</td>
        <td><em>Not measured with aligned start</em><br/><span style="color:#555;font-size:0.88em;">(unaligned 3-run baseline: 12.7 m/s, <code>crashLanded (destroyed)</code>)</span></td>
        <td>Category: ${twoLevelBadge('MATCH')}<br/>Magnitude: ${twoLevelBadge('MATCH')}<br/>Strict: ${statusBadge('PASS')}</td>
      </tr>
      <tr>
        <td><code>crash-tilt</code></td>
        <td>12.7 m/s, <code>crash</code> (3/3 runs; range 45 m)</td>
        <td>12.7 m/s, <code>crashLanded</code> (range 45 m)</td>
        <td><em>Not measured with aligned start</em><br/><span style="color:#555;font-size:0.88em;">(unaligned 3-run baseline: 12.7 m/s, <code>crashLanded (destroyed)</code>)</span></td>
        <td>Category: ${twoLevelBadge('MATCH')}<br/>Magnitude: ${twoLevelBadge('MATCH')}<br/>Strict: ${statusBadge('PASS')}</td>
      </tr>
      <tr>
        <td><code>soft-landing</code></td>
        <td>0.5-1.1 m/s, <code>soft</code><br/><span style="color:#555;font-size:0.88em;">(<code>verify.mjs</code>: 0.5, 1.0 m/s + 1 unreadable; <code>three-way-aligned</code>: 1.0, 0.7, 1.1 m/s)</span></td>
        <td>0.23 m/s in this run (0.229 exact); 0.2-1.1 m/s in earlier runs; no touchdown within 24 s in the latest six, <code>softLanded</code> when it lands</td>
        <td><em>Final landing speed &amp; category not measured in aligned run</em><br/><span style="color:#555;font-size:0.88em;">(aligned time-series logged alt/thrust/range/fuel only, reaching 0 m by t=12000ms with 782.8 kg fuel; unaligned 3-run baseline: 4.5-4.6 m/s, <code>hardLanded</code>)</span></td>
        <td>Category: ${twoLevelBadge('MATCH')}<br/>Magnitude: ${twoLevelBadge('DIVERGES')}<br/>Strict: ${statusBadge('FAIL')}</td>
      </tr>
    </table>`;
}

function rebuildComparisonSection(comparisons) {
  if (!comparisons || comparisons.length === 0) return threeWayAlignedSection() + '<p><em>Comparison was not run.</em></p>';
  const rows = comparisons
    .map((c) => {
      const match = c.categoryMatches;
      return `
      <tr>
        <td>${esc(c.scenarioId)}</td>
        <td>${fmt(c.handBuilt.landingSpeed)} m/s, <code>${esc(c.handBuilt.crashState)}</code></td>
        <td>${fmt(c.aiOnly.landingSpeed)} m/s, <code>${esc(c.aiOnly.crashState)}</code> (${c.aiOnly.runs} runs: ${c.aiOnly.landingSpeeds.map(fmt).join(', ')} m/s)</td>
        <td style="color:${match ? '#1a7f37' : '#b31d1d'};font-weight:600;">${match ? 'match' : 'DIVERGES'}</td>
      </tr>`;
    })
    .join('');
  const anyErrors = comparisons.some((c) => c.aiOnly.consoleErrors.length > 0);
  return `
    ${threeWayAlignedSection()}
    <h3>Earlier unaligned two-rebuild comparison (hand-built vs. AI-only)</h3>
    <table>
      <tr><th>Scenario</th><th>Hand-built reference</th><th>AI-only rebuild (unmodified)</th><th>Outcome category</th></tr>
      ${rows}
    </table>
    <p class="note">
      The AI-only rebuild <strong>loads and plays with zero console errors</strong> in all 3
      scenarios, and matches the hand-built reference's outcome category on 2 of 3
      (<code>free-fall</code>, <code>crash-tilt</code>) - both land at the SWF's own displayed
      precision, 12.7 m/s. <code>soft-landing</code> diverges: the hand-built reference lands
      softly (~1.0 m/s) on the exact same scripted thrust-burst timeline; the AI-only rebuild
      consistently lands at 4.5-4.6 m/s (<code>hardLanded</code>), across 3 repeated real-browser
      runs - not a one-off fluke.
      <strong>Root cause, confirmed via two follow-up checks (not left as a guess):</strong>
      running both implementations' <code>physics.js</code> directly in Node with an idealized
      fixed 40ms tick (no browser) gives nearly IDENTICAL landing speeds for both (~1.83 m/s,
      both <code>softLanded</code>) - ruling out a formula bug. Logging thrust/altitude over time
      in both real browsers shows BOTH rebuilds register all 7 Up-arrow presses identically,
      reaching full thrust (15750N) at the same wall-clock time (~3.9s) - ruling out input
      handling. What the log DOES show: the AI-only rebuild is already falling measurably faster
      and further than the hand-built one BEFORE the burn even starts (and even at the test
      script's own "t=0" sample). Cause: the hand-built rebuild's clock starts exactly when the
      test script clicks its Start button (the two are synchronized by construction); the
      AI-only rebuild has no Start button - it auto-starts during its own async boot(), before
      the test script's own clock begins, giving it an unaccounted-for head start. <strong>This
      is a gap in the test harness's synchronization for an auto-starting app, not a bug in the
      Rewriter's physics or keyboard handling</strong> - see
      <code>work/verify-results/soft-landing-timeseries.json</code> and docs/KIRO_NOTES.md for
      the full log and reasoning. Per the task that produced this comparison, the AI-only
      rebuild itself was run exactly as the Rewriter produced it - not tuned, not fixed; only
      the TEST's own synchronization gap was found and explained, which is a separate thing from
      fixing the artifact.
      ${anyErrors ? '<br/><strong>Console errors were observed</strong> - see work/verify-results/rebuild-comparison.json.' : ''}
      <br/><br/><strong>Update:</strong> a later three-way comparison (original + hand-built +
      AI-only, all aligned - see <code>src/verify/log-three-way-aligned.mjs</code>) tried a
      tighter alignment for the AI-only rebuild (polling its own already-rendered
      <code>vy-value</code> text for the first post-start change, instead of page-load-settle),
      which reduced but did NOT fully close its head start: it still reads measurably lower
      altitude than the hand-built rebuild through pure free-fall (e.g. ~37m vs. ~40.5m at
      t=3500ms), more than the <=1-tick (~40ms) residual uncertainty that polling method should
      leave. Not chased down further this pass (secondary to the original-vs-hand-built
      investigation this round prioritized) - a known, smaller, still-open gap, not silently
      left unmentioned.
    </p>`;
}

function assumptionsSection(assumptions) {
  if (!assumptions || assumptions.length === 0) return '<p><em>No assumptions recorded.</em></p>';
  return (
    '<table><tr><th>What was unspecified</th><th>Choice made</th><th>Citation</th></tr>' +
    assumptions
      .map(
        (a) =>
          `<tr><td>${esc(a.description)}</td><td>${esc(a.choiceMade)}</td><td>${esc(a.citation || '—')}</td></tr>`
      )
      .join('') +
    '</table>'
  );
}

function verdictSummary(verdict) {
  const pass = verdict.results.filter((r) => r.status === 'PASS').map((r) => r.scenarioId);
  const fail = verdict.results.filter((r) => r.status === 'FAIL').map((r) => r.scenarioId);
  const nc = verdict.results.filter((r) => r.status === 'NON_COMPARABLE').map((r) => r.scenarioId);
  const parts = [];
  if (pass.length) parts.push(`${pass.length}/${verdict.results.length} scenario(s) fully measured and matching (${pass.join(', ')})`);
  if (fail.length) parts.push(`${fail.length} scenario(s) measured and DIVERGING (${fail.join(', ')})`);
  if (nc.length) parts.push(`${nc.length} scenario(s) NOT measurable at all for their primary metric, so neither confirmed nor refuted (${nc.join(', ')})`);
  return parts.join('; ') + '.';
}

export function generateReport() {
  const verdict = JSON.parse(fs.readFileSync(path.join(RESULTS_DIR, 'verdict.json'), 'utf8'));
  const mutationPath = path.join(RESULTS_DIR, 'mutation-test.json');
  const mutation = fs.existsSync(mutationPath) ? JSON.parse(fs.readFileSync(mutationPath, 'utf8')) : null;
  const assumptions = fs.existsSync(ASSUMPTIONS_PATH) ? JSON.parse(fs.readFileSync(ASSUMPTIONS_PATH, 'utf8')) : [];
  const comparisonPath = path.join(RESULTS_DIR, 'rebuild-comparison.json');
  const comparisons = fs.existsSync(comparisonPath) ? JSON.parse(fs.readFileSync(comparisonPath, 'utf8')) : null;

  const scenarios = fs
    .readdirSync(SCENARIOS_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(SCENARIOS_DIR, f), 'utf8')));

  const sections = scenarios
    .map((scenario) => {
      const result = verdict.results.find((r) => r.scenarioId === scenario.id);
      return result ? scenarioSection(scenario, result) : '';
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Reanimator verifier report - Lunar Lander</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 920px; margin: 32px auto; padding: 0 16px; color: #1a1a1a; line-height: 1.5; }
  h1 { font-size: 1.6em; }
  h3 { margin-top: 2.2em; }
  table { border-collapse: collapse; width: 100%; margin: 0.8em 0; }
  table.mini { width: auto; }
  th, td { border: 1px solid #ccc; padding: 6px 10px; text-align: left; font-size: 0.92em; }
  th { background: #f3f3f3; }
  .note { background: #fff8e1; border-left: 4px solid #e0a800; padding: 10px 14px; font-size: 0.9em; }
  .scenario { border-top: 1px solid #ddd; padding-top: 1em; }
  code { background: #f0f0f0; padding: 1px 5px; border-radius: 3px; }
  .overall { font-size: 1.1em; }
</style>
</head>
<body>
  <h1>Reanimator verifier report: Lunar Lander</h1>
  <p class="overall">Overall verdict: ${statusBadge(verdict.status)}</p>
  <p class="note" style="font-size:1em;">
    <strong>What this verdict actually means:</strong> ${esc(verdictSummary(verdict))}
    ${verdict.status === 'PARTIAL' ? 'PARTIAL here means "no measured divergence, but not everything could be measured" - it is NOT a passing grade rounded up, and it is NOT a failure; it is reported as its own, distinct outcome, exactly as design.md\'s verdict model (PASS/PARTIAL/FAIL) defines it. See each scenario\'s "within spread?" row and note below for exactly which metric, for which scenario, could not be read.' : ''}
  </p>
  <p>
    Compares the real original (PhET's Lunar Lander .swf, run via a self-hosted Ruffle build,
    read via OCR - no JS bridge exists into it) against the hand-built HTML5 rebuild
    (<code>src/rewrite/reference/lunar-lander/</code>, read via its own exact
    <code>window.__reanimator.getState()</code> debug hook), across 3 scripted scenarios. The
    original was run 3x per scenario to measure its own natural run-to-run spread (its physics
    uses real wall-clock <code>dt</code>, not a fixed step); the rebuild's single run is checked
    against that measured spread, not against one single original run.
  </p>

  <h2>Scenarios</h2>
  ${sections}

  <h2>Mutation test</h2>
  <p>
    Does this verifier actually catch a real bug, or does it only ever pass because nothing has
    been wrong yet? This re-injects the exact "fuel-clamp ordering" divergence found earlier in
    this project's fresh-session Rewriter test into a mutated copy of the reference build, and
    re-runs the free-fall scenario against it.
  </p>
  ${mutationSection(mutation)}

  <h2 id="noise-floor">Measurement noise floor</h2>
  <p>
    Before trusting any small gap between the original and a rebuild as a real divergence, how
    much of a gap could pure measurement timing alone explain? Logged the real elapsed time
    when each OCR screenshot was actually captured vs. its SCHEDULED time (the jitter), and
    multiplied by the hand-built rebuild's own exact velocity at that moment (the best available
    velocity estimate, since OCR cannot read velocity reliably) to get an implied altitude
    uncertainty, for the <code>soft-landing</code> scenario, aligned start, OCR decoupled from
    the real-time loop (see <code>src/verify/log-three-way-aligned.mjs</code>):
  </p>
  <table>
    <tr><th>Phase</th><th>Typical jitter</th><th>Implied altitude noise</th></tr>
    <tr><td>Free-fall (t=0-3700ms, low velocity)</td><td>~48-49ms</td><td>~0.02-0.25m</td></tr>
    <tr><td>During the scripted thrust burst (t=3800-4200ms, velocity peaks ~8 m/s)</td><td>71-224ms</td><td>up to ~1.9m (transient)</td></tr>
    <tr><td>After the burst settles (t&gt;4500ms)</td><td>~48-53ms</td><td>~0.01-0.28m</td></tr>
  </table>
  <p class="note">
    An earlier version of this measurement showed jitter as high as ~970ms throughout, which
    would have swamped any real signal - that turned out to be a bug in the measurement itself
    (OCR was running synchronously inside the real-time scripted-event loop, so its own several-
    seconds-per-sample cost was bleeding into later samples' schedules - fixed by decoupling
    screenshot capture, which must stay real-time-accurate, from OCR, which does not need to).
    With that fixed, the noise floor in ALTITUDE is small (well under 0.3m) everywhere except briefly
    during the densest keypress activity, where it is still under 2m. <strong>That number is not the
    relevant one for the soft-landing verdict.</strong> This scenario amplifies timing: about 0.09 m/s
    of landing speed per 10 ms of burn timing (see the soft-landing note above), so ~50 ms of jitter
    is ~0.45 m/s of landing speed - comparable to the gap between the original and the rebuild. An
    earlier version of this paragraph concluded that the gaps seen during the thrust phase were
    'a real signal, not noise'; that conclusion is withdrawn.
  </p>

  <h2 id="ai-only">Hand-built reference vs. AI-only rebuild</h2>
  <p>
    The hand-built reference above was written directly against the decompiled source. The
    pipeline's own Analyzer/Rewriter stages were separately tested, in an isolated session with
    no access to the hand-built code, producing an independent reconstruction
    (<code>src/rewrite/fresh-session-2026-11-16/rewriter-output/</code>). This section runs the
    SAME 3 scenarios against that AI-only rebuild, unmodified, and compares its measured
    outcome to the hand-built reference's.
  </p>
  ${rebuildComparisonSection(comparisons)}

  <h2>Assumptions (Rewriter stage)</h2>
  <p>
    Every gap the BehaviorSpec left unspecified that the fresh-session Rewriter had to fill with
    a concrete choice (rewriter.md requirement #8) - recorded as structured data, not just a code
    comment, so this report can show them instead of them being discoverable only by reading
    source. 14 were recorded for Lunar Lander's fresh-session rewrite; see
    <code>src/rewrite/fresh-session-2026-11-16/rewriter-output/assumptions.json</code>.
  </p>
  ${assumptionsSection(assumptions)}

  <p style="margin-top:3em;color:#777;font-size:0.85em;">
    Generated by src/verify/report.mjs from work/verify-results/*.json (not committed - contains
    paths to screenshots of a license-unconfirmed asset, see samples/SOURCES.md). This HTML file
    itself contains no images and only derived numbers/text, and is safe to commit under docs/.
  </p>
</body>
</html>`;

  return html;
}

const isMain = process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
if (isMain) {
  const html = generateReport();
  const outPath = path.join(HERE, '..', '..', 'docs', 'verifier-report.html');
  fs.writeFileSync(outPath, html);
  console.log('Wrote', outPath);
}
