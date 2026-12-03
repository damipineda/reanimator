# Reanimator

Converts an openly licensed, deterministic ActionScript 1/2 (.swf) educational
simulation into editable HTML5/JS, and measures (not just claims) how closely
the rebuild matches the original. See `.kiro/steering/product.md` for the
full mission and `.kiro/specs/reanimator-core/` for requirements/design.

**License:** Reanimator's own code is MIT (`LICENSE`). The reconstructed
game, recovered geometry, and recovered/supplied strings are a CC BY 3.0 US
derivative of PhET's Lunar Lander, with required attribution - see
**[`NOTICE.md`](./NOTICE.md)** for exactly which files that covers.

**Current scope (reduced, Dec 2026 submission):** one sample (not committed, see
below). The tools are a CLI and a local app (`npm run app`, 127.0.0.1 only); the public
demo page is static and never calls a model. SCORM 1.2 export and localization exist
but were never tested in a real LMS or with a human translator. No second sample.

## Try it yourself (about 15 minutes, free)
You need Node 20+ and Java 17+ ([Adoptium](https://adoptium.net)).
```
git clone https://github.com/damipineda/reanimator.git
cd reanimator                          # npm ci may warn about skipped install scripts; nothing here needs them
npm ci
npm run setup                          # FFDec, Chromium, Ruffle, sample SWFs (add --with-lunar-lander)
```
Get a free key at [openrouter.ai](https://openrouter.ai) (Settings -> Keys; no card). Then, in the
same terminal (PowerShell 7 shown; in Windows PowerShell 5.1 `-MaskInput` does not exist and the key
would be echoed, so set the variable directly. On macOS/Linux use `export NAME=value`):
```
$env:REANIMATOR_LLM_PROVIDER = "openai-compatible"
$env:REANIMATOR_LLM_BASE_URL = "https://openrouter.ai/api/v1"
$env:REANIMATOR_LLM_MODEL    = "nvidia/nemotron-3-ultra-550b-a55b:free"
$env:REANIMATOR_LLM_MAX_TOKENS = "32000"
$env:REANIMATOR_LLM_API_KEY  = Read-Host "OpenRouter key" -MaskInput

npm run convert -- local-samples/swf-rs/PlaceObject2-ClipActions-CS6.swf   # ~2-3 min, 3 model calls
npm run app                                                                 # or upload in the browser: http://127.0.0.1:8790/
```
With `npm run setup -- --with-lunar-lander`, `npm run convert -- local-samples/lunar-lander.swf`
converts Lunar Lander and verifies it against the original in Ruffle (about 8 minutes). Free models
allow 50 requests a day, and one conversion uses 3 to 5. Results differ between runs and models;
the report says what was and was not measured.

## Install
```
npm install
npm run setup
```
Requires Java (for FFDec) and Node 20+. `npm run setup` downloads FFDec into `tools/` (gitignored);
`FFDEC_JAR_PATH` overrides it. See `.kiro/steering/tech.md` for the full stack.

## The sample this repo is built against: PhET's Lunar Lander

This repo does **not** include, and will never commit, `lunar-lander.swf`
(or any screenshot/render of it - see the public demo page section below).
Its provenance (a community upload to the Internet Archive, not an
official PhET copy) and exact license path are not fully confirmed - see
`samples/SOURCES.md` for the full reasoning and the current decision.

**You only need this file for LOCAL runs** of the full verifier
(`src/verify/verify.mjs`) or the extraction/analysis pipeline against a
real `.swf`. The committed repo, its tests, and its public demo page all
work fully without it - get your own copy only if you want to reproduce
those specific local-only steps yourself:

1. Download it yourself:
   `https://archive.org/download/flash_lunar-lander/lunar-lander.swf`
   (SHA-256 `BFCC79493C0C7D189140A34C997563EB499C0A791FDFE969BB3463A2001A6A97`
   - verify this matches before using it; a mismatch means you have a
   different, unverified file).
2. Place it at `local-samples/lunar-lander.swf` (gitignored - this path is
   intentionally outside `samples/`, which only holds files whose license has
   actually cleared the promotion rule in `samples/SOURCES.md`, and outside
   anything this repo would ever publish via GitHub Pages).
3. Run the pipeline/tests pointed at that local path (see
   `docs/KIRO_NOTES.md` for the exact commands used during development, and
   "Running the full verifier" below).

## Convert a SWF: `reanimator convert`
```
# 1. configure an LLM (env vars only; the key is never written to disk or committed)
$env:REANIMATOR_LLM_PROVIDER = "anthropic"          # or "openai-compatible"
$env:REANIMATOR_LLM_MODEL    = "<model id>"          # no default: ids go stale
$env:REANIMATOR_LLM_API_KEY  = "<your key>"          # or ANTHROPIC_API_KEY / OPENAI_API_KEY
# optional: REANIMATOR_LLM_BASE_URL, REANIMATOR_LLM_MAX_TOKENS (default 16000),
#           REANIMATOR_LLM_PRICE_INPUT_PER_MTOK / REANIMATOR_LLM_PRICE_OUTPUT_PER_MTOK
#           (USD per million tokens; only used to print a cost estimate)

# 2. run it
npm run convert -- local-samples/lunar-lander.swf     # or: node bin/reanimator.mjs convert <file.swf>
```
**Status: one real-model run, on 2026-12-03,** with `nvidia/nemotron-3-ultra-550b-a55b:free` via
OpenRouter, on `lunar-lander.swf`. It took 500 s and made 3 live calls (Analyzer, Rewriter, one
repair), 38,954 tokens in and 26,397 out, at $0 on a free model.
- **The first build did not load:** it imported `strings.json` as a JavaScript module. The
  load check caught this, and one repair fixed it.
- **Verdict FAIL:** free-fall and crash-tilt matched (12.7 m/s crash on both sides). Those two
  scenarios use no thrust, so they only check gravity and crash classification. In
  soft-landing the generated lander was still in flight at the last checkpoint, while the
  original had landed. In that run only 1 of 3 original runs was readable by OCR, and it read
  0 m/s, an implausible value.
- The Rewriter recorded 16 assumptions for things the source did not give it, including
  stage size, initial fuel, landing-spot positions and boulders.
- **A bug the load check missed:** that build loads `fetch('../strings.json')`, which only works at
  a server root. The load check now serves builds below the root. Re-run with it (same cached
  Analyzer/Rewriter responses), the conversion fails: two repairs did not fix it, so it was not
  verified. Both runs are on the demo pages (`web/runs/`).
- **Other inputs:** two swf-rs test files (MIT) converted and behave correctly when checked by hand
  (not verified automatically). One of them was converted again on a fresh clone following
  "Try it yourself", and it loaded first time with different code.
- Model output is not deterministic, so another run can give different code and a different
  verdict. Before that run, the command had only been tested against a
  local server replaying recorded responses.

Before any work, `convert` checks the input: anything without an FWS/CWS/ZWS signature, and
ActionScript 3 movies (FileAttributes AS3 flag or DoABC tags), are rejected before any LLM
call. LZMA (ZWS) bodies can't be inspected, so they go through with a warning.

Pipeline: FFDec extract -> Analyzer (LLM) -> Rewriter (LLM) -> headless load check in
Chromium, with up to 2 LLM repair attempts (`--max-repairs N`) -> verifier -> HTML report.
Each run writes `work/convert/<sha256-prefix>/` (extracted files, the generated `build/`,
`run-record.json`, `report.html`); `work/` is gitignored and never committed.

- **Cache:** every LLM response is cached by the SHA-256 of the exact request (provider,
  model, max tokens, system prompt, prompt) in `.cache/reanimator/` (gitignored; override
  with `REANIMATOR_CACHE_DIR`). Re-running the same conversion makes no API call and costs
  nothing; `--no-cache` forces live calls.
- **Verifier:** compares the generated build with the original in Ruffle on the scripted
  scenarios in `scenarios/<swf name>/`. It needs the local-only assets described above
  (`local-samples/lunar-lander.swf`, `local-samples/ruffle/`); without them it is reported as
  SKIPPED, never as a pass. Other SWFs are converted but not verified (the original-side
  harness only plays that one file).
- **The report states how far the output is from the original** using only measured facts, lists
  what was *not* measured, and shows every LLM call (live vs cached), tokens, and cost. Cost is
  `not computed` unless you set the two price variables; Kiro credits are not visible to the CLI.
- Exit code 0 = the pipeline ran to the end (this does **not** mean the output matches the
  original; read the report), 1 = it stopped at a stage, 2 = usage error.

## Local app: `npm run app`
```
# same LLM env vars as above, in the same terminal
npm run app                      # http://127.0.0.1:8790/  (port: REANIMATOR_APP_PORT)
```
A page to upload a `.swf`. It shows live progress per stage, then the generated build
(sandboxed iframe), the report, model name, live/cached calls, tokens, repairs and failures,
and a button that downloads the build as a SCORM 1.2 package. The server:
- binds to 127.0.0.1 only;
- rejects requests whose `Host` isn't 127.0.0.1/localhost on its port, and any non-GET whose
  `Origin` isn't the app itself, so other pages open in your browser can't start a conversion
  that spends your key;
- validates the upload (signature, 20 MB limit, rejects ActionScript 3), saves it to the
  gitignored `uploads/`, and runs the same `convert` CLI as a child process. It adds no
  pipeline logic;
- reads the key only from the environment and scrubs it from everything it relays.

**Verification only works for `lunar-lander.swf`; other files are converted but NOT verified.**
The page shows this as a permanent banner. One conversion runs at a time.

## Export to SCORM 1.2: `reanimator export-scorm`
```
node bin/reanimator.mjs export-scorm <buildDir> --out lesson.zip [--title "Lunar Lander"]
```
Packages a build with `imsmanifest.xml` (it lists every file), a launch page and a small
LMS API shim (LMSInitialize, `lesson_status = completed`, LMSCommit, LMSFinish; it also runs
without an LMS). The zip is deterministic. It refuses (exit 1) if the build references files
outside the package, because those would not load offline. The hand-built rebuild is refused
for this reason: it loads `../strings.json`. The AI-only build packages cleanly.
**Not verified:** no XSD validation and no real LMS (Moodle, SCORM Cloud). The tests check
the manifest, the file list and the API call order against a fake API in Chromium.

## Translate: `reanimator localize`
```
node bin/reanimator.mjs localize <buildDir> --strings-template es.json [--strings PATH]
node bin/reanimator.mjs localize <buildDir> --translation es.json --out <dir> [--strings PATH]
```
Writes a template of the build's `strings.json`, then produces a copy of the build in which
only the strings file differs. It rejects missing/extra keys, type changes and dropped
placeholders. An identity translation gives a byte-identical build (property test). Text drawn
in code or images is not in `strings.json` and can't be translated this way (e.g. the
AI-only build's hard-coded "Boulder crash!"). For the hand-built rebuild, pass
`--strings src/rewrite/reference/strings.json`.

## Run the tests
```
npm test
```
246 tests in 15 files (plus 1 skipped that needs a machine without FFDec): the hand-built rebuild's unit tests, property-based tests
(`fast-check`: scenario round-trip, verdict monotonicity, fuel never negative, SCORM manifest
lists exactly the packaged files, identity translation is byte-identical), the pipeline
orchestrator, LLM provider/cache, SWF validation, the app server (Host/Origin, upload limits,
path traversal, key scrubbing) and browser checks (Playwright Chromium). None need
`local-samples/` or network access; one SWF-validation test runs only if
`local-samples/lunar-lander.swf` is present. `vitest.config.mjs` excludes `work/` and
`local-samples/` from test discovery on purpose.

## View the demo page (no API key, no live LLM call, no original SWF needed)
The whole demo (`web/index.html`) is plain static files using only
relative paths and `fetch()`/`<iframe>` - it needs to be served over HTTP
(not opened as a `file://` URL), but **any** static file server works,
not just this repo's own `web/serve.mjs`. For example, from the repo root:
```
node web/serve.mjs                 # this repo's own minimal server, no extra install
# or, with nothing from this repo installed at all:
python -m http.server 8100
npx serve .
```
then open `http://localhost:<port>/web/index.html`. Shows the rebuilt game
(playable), the already-generated verifier report, the BehaviorSpec with
its recorded assumptions, the recovered-vs-supplied string table, and the
required PhET attribution/modification notice. Everything on that page is
read from files already committed in this repo - it does not touch
`local-samples/`, call any LLM, or embed any screenshot/render of the
original `.swf` (see the attribution block on the page itself for why).

`web/runs/index.html` shows the conversions made with a real model: Lunar Lander (verified, FAIL
2/3) and two swf-rs test files (converted, not verified, checked by hand). Each build is shown unchanged,
together with its run record, report, BehaviorSpec rules and assumptions. These pages are generated
by `node src/demo/build-run-pages.mjs` from the gitignored run directories in `work/`.

You can also open `docs/verifier-report.html` directly, served the same
way (served over HTTP; it fetches nothing itself, but the demo page
embedding it does, so the whole repo root needs to be reachable).

### Publishing the demo via GitHub Pages
`.github/workflows/pages.yml` publishes the repository as-is (no build
step) on every push to `main`. To enable it: **Settings -> Pages ->
Source: GitHub Actions**. The public URL will be
`https://<you>.github.io/<repo>/web/index.html`. Because Pages serves the
whole repo root (not a `/docs`-only subset), `web/index.html`'s relative
links to `src/`, `scenarios/`, and `docs/verifier-report.html` all resolve
the same way they do locally. `local-samples/` and `work/` are gitignored,
so they are never part of what gets published - the original `.swf` and
any render of it can't end up on the public site even by accident.

## Running the full verifier (optional, needs local-only assets)
`src/verify/verify.mjs` drives the REAL original (via a self-hosted Ruffle
build + OCR) and the rebuild (via its own debug state) through 3 scripted
scenarios and produces `work/verify-results/*.json` (gitignored) plus
`docs/verifier-report.html`. This needs, in addition to
`local-samples/lunar-lander.swf` (above):

- `local-samples/ruffle/ruffle.js` and its two companion `.wasm` files
  (a self-hosted Ruffle build - see https://ruffle.rs for the selfhosted
  package; the two `.wasm` files must sit next to `ruffle.js`, not just
  the `.js` file by itself).

Then:
```
node src/verify/verify.mjs      # all 3 scenarios, writes work/verify-results/
node src/verify/mutation-test.mjs  # re-injects a real, previously-found bug and measures whether the verifier catches it
node src/verify/report.mjs      # regenerates docs/verifier-report.html from the results above
```
The repo and its tests work without any of this present; it is only needed
to reproduce the verifier's own measurements from scratch rather than
reading the already-committed `docs/verifier-report.html`.

## Pipeline artifacts
- `src/contracts/` - shared TypeScript types + JSON Schemas for every
  stage's input/output (`BehaviorSpec`, `Scenario`, `VerifyResult`,
  `Verdict`, `RewriteOutput`, ...).
- `src/prompts/` - the Analyzer and Rewriter stage prompts, as versioned
  files.
- `src/rewrite/reference/lunar-lander/` - the hand-built HTML5/JS rebuild
  (the one the demo page plays and the verifier checks).
- `src/rewrite/fresh-session-2026-11-16/` - a separate, fresh-context test
  of the automated Analyzer -> Rewriter pipeline against the same source,
  kept for an honest comparison against the hand-built version (see
  `docs/KIRO_NOTES.md`).

## Status
See `.kiro/specs/reanimator-core/tasks.md` for the current task checklist and
`docs/KIRO_NOTES.md` for a running log of findings, decisions, and
Kiro-usage notes - including the verifier's own measured blind spots (it
does not catch every real bug, and says so).
