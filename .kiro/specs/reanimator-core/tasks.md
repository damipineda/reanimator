# Implementation Plan: Reanimator Core

## Phase 0: Feasibility spike (go/no-go)
- [ ] 0.1 Choose 2 openly licensed AS2 SWFs; record author, license, URL in samples/SOURCES.md (Req 9)
      STATUS: NOT done. Lunar Lander is AS2-confirmed and CC BY 3.0-eligible but still
      "candidate only" (samples/SOURCES.md) pending the PhET Option A/B email. No second
      sample found (Wave on a String dropped, unconfirmed). Zero samples committed yet.
- [x] 0.2 Export scripts and assets with FFDec CLI; confirm readable output (Req 2)
      DONE on lunar-lander.swf: scripts, text, and full XFL (shapes+placement matrices)
      exported and parsed. See docs/KIRO_NOTES.md and work/lunar-lander/.
- [x] 0.3 Play each SWF with self-hosted Ruffle in a Playwright page and capture a screenshot (Req 5)
      DONE, exceeded: determinism measured (5 runs), a real Ruffle input bug found and
      fixed (needs a focus click before buttons respond), OCR calibrated to read its gauges.
- [x] 0.4 Have an LLM translate ONE simple SWF to HTML5/JS; judge by eye whether it resembles the original (Req 4)
      DONE, exceeded the "judge by eye" bar: built 3 stages (scene, physics+controls,
      landing/crash/score/pause/reset) with 38 unit tests and a real 5-run comparison
      against the original. CAVEAT: the translation was done directly by this agent in
      the session, not via an automated LlmProvider pipeline call - equivalent in spirit,
      but worth naming explicitly for the write-up (see chat answer).
- [ ] 0.5 Decision: GO if 0.2 to 0.4 work for at least one sample; otherwise change idea
      NOT recorded. 0.2-0.4 all worked, well past the minimum bar - recommendation is GO
      on technical feasibility. The decision is explicitly not just technical though: it
      also depends on resolving 0.1's license gap before any public demo, which is a
      product/legal call for the project owner, not something to tick off silently here.

## Phase 1: Foundation
- [x] 1.1 Project setup: TypeScript, Vitest, fast-check, Playwright (no linter configured)
- [x] 1.2 Contracts and JSON schemas in src/contracts/ (Req 2, 3, 5)
- [x] 1.3 LlmProvider interface, two providers (anthropic, openai-compatible), content-addressed cache (Req 1.4, 10)
## Phase 2: Pipeline stages
- [x] 2.1 SWF validation and AS3 rejection (Req 1): src/pipeline/swf-validate.ts, used by the CLI and the app.
      ZWS (LZMA) cannot be inspected; the CLI lets it through with a warning, the app rejects it.
- [x] 2.2 Extractor wrapper around FFDec (Req 2)
- [x] 2.3 Analyzer: prompt, schema validation, retry (Req 3)
- [x] 2.4 Rewriter: prompt, headless load check, repair loop (Req 4)
- [x] 2.5 End-to-end run on sample 1 from CLI: one real-model run (2026-12-03, nemotron-3-ultra free via
      OpenRouter): completed, 1 repair, verdict FAIL (2/3 scenarios). See README.
## Phase 3: Verifier
- [~] 3.1 Scenario format and runner. No seeded Math.random/Date injection (Lunar Lander does not use them).
- [~] 3.2 Capture for original (Ruffle) and rebuild: numeric readouts via OCR (original) and debug state
      (rebuild), NOT pixel frames.
- [~] 3.3 Thresholds, determinism check (noise floor over repeated original runs), NON_COMPARABLE handling.
      No pixel diffing.
- [~] 3.4 HTML report with per-scenario metrics and verdict; no side-by-side frames or diff overlay.
- [~] 3.5 Property tests: 2 (scenario round-trip) and 6 (verdict monotonicity) done, plus fuel-never-negative.
      1 (harness determinism) and 3 (generated event sequences) NOT done.
- [~] 3.6 Hook: re-runs the unit/property test suite (not the full verifier, which needs local-only assets)
      on saves under src/rewrite/ or src/prompts/.
## Phase 4: Product features
- [x] 4.1 Localization (Req 7): `reanimator localize`; identity translation byte-identical (property 4).
      Text hard-coded in code/images is out of reach. Not tested with a human translator.
- [x] 4.2 SCORM 1.2 export and property test 5 (Req 8): `reanimator export-scorm` and a button in the app.
      NOT validated against the XSD or tested in a real LMS. The hand-built rebuild is refused
      (it loads ../strings.json from outside the package).
- [~] 4.3 Local web UI (`npm run app`, 127.0.0.1 only): upload, live stage progress, sandboxed build,
      report, SCORM download. No in-app BehaviorSpec view or translation editor.
- [x] 4.4 Attribution display (report + demo page)
## Phase 5: Showcase and submission
- [ ] 5.1 3 to 4 showcase samples: only 1 (Lunar Lander), and it is local-only (license path unconfirmed).
- [x] 5.2 Public static demo on GitHub Pages; README; LICENSE
- [x] 5.3 docs/KIRO_NOTES.md
- [ ] 5.4 Blog post and social post; 3-minute YouTube video
- [ ] 5.5 Submit on Devpost; /.kiro is committed and not in .gitignore (checked)
