# Vibing Cat Beat Grid Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Phase-lock the vibing cat to a per-track bytebeat beat grid (computed offline or on-demand), and build a bytebeat-only test lab with expected-beat metadata to validate and later tune the general detectors.

**Architecture:** One pure DOM-free `beat-grid.mjs` (onset envelope → autocorrelation → period+phase+confidence) with three consumers: the cat-lab page (live), a corpus batch pass (grids into `analysis-data.mjs`), and a new `BytebeatDetector` that fires beats from the app's sample clock instead of inferring tempo from spectra. Legacy detectors remain as fallback.

**Tech Stack:** ES modules, rollup (new `cat-lab.js` bundle), Web Audio AnalyserNode + existing AudioWorklet, Node audit scripts. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-12-vibing-cat-beat-grid-design.md`

## Global Constraints

- Tabs for indentation; ESLint: `max-len` 110, no dangling commas, `arrow-parens: as-needed`. New files must be eslint-clean (0 errors); modified files at/below per-file baseline (`git stash` comparison).
- Pure logic (beat grid, detector) stays DOM-free so Node audits import it directly.
- Commit `src/` + rebuilt `build/` together; never hand-edit `build/`; run `npm start` before committing.
- Audits must pass before every commit: `node scripts/audit-beat-grid.mjs`, plus existing `audit-radio.mjs`, `audit-analysis.mjs`, `audit-track-card.mjs`, `audit-legend.mjs`.
- No new npm dependencies; do not modify `vendor/` or the sprite atlas.
- Do not change existing detector/engine behavior except where a task says so.
- The embedded OpenCode browser cannot run AudioWorklets — lab verification there is limited to "page loads, no console errors, UI renders"; real-audio verification is Ray's in Chrome.

## Review Focus

1. **Throwing/NaN code in the lab** (e.g. `t%0`): grid returns null, lab shows "no rhythm found", detectors keep running, nothing crashes. — Test: `computeBeatGrid('t % 0', …)` returns null; audit Task 1.
2. **rAF stall / tab background**: sample clock advances while rAF is stalled; on resume the BytebeatDetector must fire at most one beat per `update()` call, never a catch-up burst. — Test: two updates spanning 3 beat crossings → 1 firing; audit Task 4.
3. **Sample-rate mismatch**: grid period is in samples at the track's actual rate; the detector's clock and grid must agree (code written for 8 kHz played at 44.1 kHz must not double/halve the tempo). — Test: same code at two rates → bpm equal, periods scaled by rate ratio; audit Task 1.
4. **Untrusted/absent grid**: confidence < 0.15 or no grid → BytebeatDetector delegates to its fallback detector and mirrors its outputs exactly. — Test: fallback sees identical `isBeat`/`estimatedBPM`; audit Task 4.
5. **Repeated on-demand computes**: the grid provider computes at most once per track hash (cached), even across detector re-creation. — Test: provider call count === 1 across two detector instances; audit Task 4.

---

### Task 1: `beat-grid.mjs` — pure grid math + audits

**Files:**
- Create: `src/dance/beat-grid.mjs`
- Create: `scripts/audit-beat-grid.mjs`

**Interfaces:**
- Consumes: `compileFormula(code, mode, sampleRate)` from `src/analysis/eval.mjs` (returns `fn(t)` → byte 0–255, `-1` on NaN; throws on compile error).
- Produces (used by Tasks 2–5):
  - `computeOnsetEnvelope(samples, sampleRate, { envRate = 250 })` → `{ envelope: Float32Array, envRate }` — envelope bin k = sum of rectified first differences of samples in that bin, detrended by moving-average subtraction (window ≈ 0.5 s).
  - `computeBeatGridFromSamples(samples, sampleRate, opts)` → `{ bpm, periodSamples, phaseSamples, confidence }` | `null`
  - `computeBeatGrid(code, { sampleRate, mode = 'Bytebeat', seconds = 30 })` → same | `null` — renders up to `seconds` of samples (cap 3 M) with per-sample try/catch → `-1` (same fallback as `analyze.mjs`), then calls `computeBeatGridFromSamples`.
- Algorithm: autocorrelate the detrended envelope over lags for 40–220 BPM; parabolic-interpolate the peak; evaluate ×2 and ÷2 lag candidates and prefer the stronger fold energy with a mild bias toward 60–160 BPM; phase = energy-max bin of the envelope folded modulo the chosen lag; `confidence` = (peak − mean) / (max − mean) of the autocorrelation in range; return null when `confidence < 0.15` or envelope is near-zero.

- [x] **Step 1: Write the failing audit** `scripts/audit-beat-grid.mjs` — same `test()`/`runAll` framework as `scripts/audit-radio.mjs`. Tests (all at `sampleRate` 8000 unless stated):
	- `impulse train: t % 4096 < 64 ? 200 : 0` → grid non-null, `periodSamples` within ±8 of 4096, `phaseSamples` within ±64 of 0, `bpm` within ±1 of 117.2.
	- `half-time: t % 8192 < 64 ? 200 : 0` → `periodSamples` within ±8 of 8192 (not the 4096 alias).
	- `kick+hat: t % 4096 < 64 ? 200 : t % 2048 < 32 ? 80 : 0` → `periodSamples` ≈ 4096 (kick dominates the hat).
	- `rate invariance`: the impulse-train code at 44100 → `bpm` within ±1 of the 8000 Hz result, `periodSamples` ≈ 4096 × 44100/8000 ± 100.
	- `silence: '0'` → null.
	- `NaN code: 't % 0'` → null.
	- `aperiodic noise` (LCG bytes, reuse the generator pattern from `scripts/audit-analysis.mjs`) → null.
- [x] **Step 2: Run** `node scripts/audit-beat-grid.mjs` — Expected: FAIL (module not found).
- [x] **Step 3: Implement** `src/dance/beat-grid.mjs` with the three exports above.
- [x] **Step 4: Run** `node scripts/audit-beat-grid.mjs` — Expected: all PASS.
- [x] **Step 5: `npx eslint src/dance/beat-grid.mjs scripts/audit-beat-grid.mjs`** — Expected: 0 errors. Commit: `feat: beat-grid — onset envelope autocorrelation for bytebeat pulse detection`.

### Task 2: Sprite extraction + lab page skeleton

**Files:**
- Create: `src/dance/sprite.mjs`
- Modify: `src/vibing-cat.mjs` (replace local constants + `_drawFrame` body with sprite.mjs usage — behavior identical)
- Create: `cat-lab.html` (repo root, next to `index.html`)
- Create: `src/cat-lab.mjs`
- Modify: `rollup.config.mjs` (add `{ input: './src/cat-lab.mjs', output: { file: './build/cat-lab.js', format: 'es', sourcemap: true }, plugins: [terser()] }`)

**Interfaces:**
- Produces: `sprite.mjs` exports `FRAME_COUNT = 264, FRAME_W = 400, FRAME_H = 360, COLS = 12, SPRITE_URL = './vendor/cat-sprite.webp'` and `drawSpriteFrame(ctx, sprite, frameIdx, scale, canvas)` — the fit-to-canvas, bottom-left-anchor logic from `vibing-cat.mjs` `_drawFrame`, unchanged.
- `cat-lab.mjs` structure: header controls (`<select id="lab-mode">` Bytebeat/Floatbeat/Funcbeat, `<select id="lab-rate">` 8000/32000/44100/48000, `<textarea id="lab-code">`, Play/Stop buttons), cat `<canvas id="lab-cat">`, placeholder `<div id="lab-timeline">` (Task 3 fills it).
- Audio path (mirrors `index.mjs:1387`): `new AudioContext()` → `addModule('./build/audio-processor.mjs')` → `AudioWorkletNode` → connect destination + `createAnalyser()` (fftSize 1024, `smoothingTimeConstant = 0`). Play sends `{ mode, setFunction: code, sampleRate, isPlaying: true, resetTime: true }` via `node.port.postMessage`; Stop sends `{ isPlaying: false, resetTime: true }`. Track the playhead with `node.port.addEventListener('message', e => { if (typeof e.data.byteSample === 'number') this.byteSample = e.data.byteSample; })`.
- Cat animation: `HybridDetector` + `DanceEngineV3` in the same rAF loop shape as `vibing-cat.mjs _loop()` (dt clamp 0.001–0.05), so the lab dances from the start.

- [x] **Step 1: Create `src/dance/sprite.mjs`** and refactor `vibing-cat.mjs` to use it (no behavior change).
- [x] **Step 2: Verify no regression**: `node scripts/audit-radio.mjs` (52 pass), `npx eslint src/vibing-cat.mjs src/dance/sprite.mjs` (0 errors).
- [x] **Step 3: Create `cat-lab.html` + `src/cat-lab.mjs` + rollup entry.** Page links `./style.css` for variables plus a small inline style block; loads `./build/cat-lab.js` as a module.
- [x] **Step 4: `npm start`** — Expect `build/cat-lab.js` created.
- [x] **Step 5: Browser check** (embedded, worklet-stubbed per the established method): load `http://localhost:8765/cat-lab.html`, confirm no console errors, controls render. Commit: `feat: cat-lab skeleton — audio path, code input, dancing cat`.

### Task 3: Lab timeline, scoring, examples dropdown mechanism

**Files:**
- Create: `src/cat-lab-timeline.mjs`
- Modify: `src/cat-lab.mjs` (wire timeline + scoring + dropdown)
- Create: `src/cat-lab-examples.mjs` (mechanism + ONE example; Task 6 expands)

**Interfaces:**
- Consumes: `computeOnsetEnvelope`, `computeBeatGrid` (Task 1); `BeatDetector`, `HybridDetector` (existing).
- Produces:
  - `src/cat-lab-examples.mjs`: `export const LAB_EXAMPLES = [{ name, code, mode, sampleRate, expected }]` where `expected = { beats: { every, phase, level }, subBeats: [{ every, phase, level }] }` — intervals in samples at `sampleRate`. Task 3 ships one example: `{ name: 'Kick 117', code: 't % 4096 < 64 ? 200 : 0', mode: 'Bytebeat', sampleRate: 8000, expected: { beats: { every: 4096, phase: 0, level: 1 }, subBeats: [] } }`.
  - Timeline module: `createTimeline(canvas, { envRate })` with `setEnvelope(env, envRate)`, `addMarker(row, samplePos, level)`, `setExpected(markers)`, `render(playheadSample)` — scrolling window (~10 s visible), rows: envelope waveform (filled), expected (grid or manual), manual, spectral firings, hybrid firings.
  - Scoring: per detector, precision/recall/F with ±50 ms tolerance vs the expected set (manual markers override grid beats when any exist), updated ~4 Hz, displayed in a fixed panel.
  - Manual markers: click on the expected row adds a marker at that sample; click on an existing marker removes it.

- [x] **Step 1: Implement timeline module** (envelope render + marker rows + click add/remove).
- [x] **Step 2: Wire into `cat-lab.mjs`**: render cached envelope via `computeBeatGrid`'s render path (export the rendered samples from `computeBeatGrid` as `grid.samples`? No — keep memory slim: `cat-lab.mjs` renders samples itself via `compileFormula` for the envelope, and calls `computeBeatGridFromSamples` so render happens once).
- [x] **Step 3: Scoring panel + expected markers from `LAB_EXAMPLES[0].expected`** (expand `{every, phase}` to marker list over the rendered duration).
- [x] **Step 4: Verify in stubbed browser**: page loads, envelope draws, markers render, no console errors. Commit: `feat: cat-lab timeline — envelope, expected/detected markers, onset scoring`.

### Task 4: `BytebeatDetector` + vibing-cat wiring

**Files:**
- Create: `src/dance/bytebeat-detector.mjs`
- Modify: `src/vibing-cat.mjs` (COMBOS, grid provider, detector creation)
- Modify: `src/index.mjs` (supply the grid provider)
- Modify: `scripts/audit-beat-grid.mjs` (detector section)

**Interfaces:**
- Consumes: `computeBeatGrid` (Task 1); `getAnalysis(track)` from `src/analysis-data.mjs` (gains `beatGrid` in Task 5 — Task 4 must tolerate it being `undefined`).
- Produces:
  - `new BytebeatDetector(sampleRate, { getSampleCount, getGrid, fallback })` — duck-typed like the other detectors: `update(analyser, dt, now)` plus public `isBeat, estimatedBPM, bassEnergy, midEnergy, trebEnergy, isDownbeat, beatInBar, kickDensity, snareProminence, beatPredictionConfidence, vibeIntensity, gridActive`.
  - Trusted grid = `getGrid()` returns `{ periodSamples, phaseSamples, confidence }` with `confidence >= 0.15`. With a trusted grid: `isBeat` fires when the sample clock (`getSampleCount()`) crosses a grid beat since the previous update — **at most one firing per update** (Review Focus 2); `estimatedBPM = grid.bpm`; band energies from the analyser (`getByteFrequencyData`, bass bins 0–8, mid 8–64, treb 64–256, peak-follower envelopes like `hybrid-detector.mjs`); `beatInBar = 0`. Without: delegate every output to `fallback` (which the caller keeps updated by calling `fallback.update` first — the BytebeatDetector calls `fallback.update(analyser, dt, now)` itself when delegating), `gridActive = false`.
  - `vibing-cat.mjs`: `COMBOS` gains three Bytebeat entries first (`Bytebeat · Expressive v3`, `Bytebeat · Groove v2`, `Bytebeat · Classic v1`); `STORAGE_COMBO` bumped to `'coderadio.cat.combo.v3'`; `attachAudio` tracks `byteSample` from the worklet port (own listener) and creates the detector with `getSampleCount: () => this._byteSample` and `getGrid: () => this._gridProvider()`, `fallback: this._hybridDet`.
  - `index.mjs`: after `vibingCat.attachAudio(...)`, call `vibingCat.setGridProvider(() => this._catGridProvider())` where `_catGridProvider()` returns the stored grid (`getAnalysis(radio.currentTrack)?.beatGrid`) or kicks off a one-shot background `computeBeatGrid(currentTrack.code, …)` cached by `track.hash` (Review Focus 5: one compute per hash, stored in a `Map`).

- [x] **Step 1: Write failing detector tests** in `scripts/audit-beat-grid.mjs`: stub analyser (`getByteFrequencyData` fills a Float32Array), fake clock; (a) trusted grid → `isBeat` true exactly at crossing updates, never twice in a row without a crossing; (b) two updates spanning 3 crossings → exactly 1 firing on the resume update; (c) `confidence: 0.1` grid → outputs identical to fallback's; (d) `getGrid()` null → same; (e) provider called once across two detector instances sharing a cache.
- [x] **Step 2: Run** — Expected: FAIL (module not found).
- [x] **Step 3: Implement** `bytebeat-detector.mjs` + wiring in `vibing-cat.mjs` + `index.mjs`.
- [x] **Step 4: Run** `node scripts/audit-beat-grid.mjs` — all PASS; `node scripts/audit-radio.mjs` still 52; `npx eslint` on touched files at/below baseline.
- [x] **Step 5: `npm start`, commit**: `feat: BytebeatDetector — sample-clock phase-lock to beat grids, default combo`.

### Task 5: Corpus batch pass + analysis-data fields

**Files:**
- Create: `scripts/analyze-beat-grids.mjs`
- Modify: `scripts/make-analysis-data.mjs`
- Modify: `src/analysis-data.mjs` (`getAnalysis` gains `beatGrid`)

**Interfaces:**
- `analyze-beat-grids.mjs [--seconds 30] [--out analysis-results.json]`: for every track in the corpus (reuse `loadAllTracks` from `src/analysis/corpus.mjs`), render the first `seconds` (per-sample try/catch → `-1`), `computeBeatGridFromSamples`, and merge `beatGrid: { bpm, periodSamples, phaseSamples, confidence }` into `analysis-results.json.tracks[hash]`. Progress line every 25 tracks; idempotent (re-runs overwrite).
- `make-analysis-data.mjs`: emit `b: { p: periodSamples, h: phaseSamples, c: confidence }` only when `beatGrid` exists and `confidence >= 0.15`.
- `getAnalysis(track)` returns `beatGrid: v.b ? { periodSamples: v.b.p, phaseSamples: v.b.h, confidence: v.b.c } : null`.

- [x] **Step 1: Implement** the batch script + generator + `getAnalysis` change.
- [x] **Step 2: Smoke**: run with `--seconds 30` limited to a few tracks (add `--limit N` flag), verify merged JSON shape.
- [x] **Step 3: Full run in background** (all ~1869 tracks; estimated 10–40 min), then `node scripts/make-analysis-data.mjs`, `npm start`.
- [x] **Step 4: Gate**: `node scripts/audit-beat-grid.mjs`, `audit-radio.mjs`, `audit-analysis.mjs`, `audit-track-card.mjs` all pass; eslint clean on touched files. Commit: `feat: corpus beat grids — batch pass + analysis-data fields`.

### Task 6: Example library + expected-vs-detected overlay

**Files:**
- Modify: `src/cat-lab-examples.mjs` (expand to 5–6 examples)
- Modify: `src/cat-lab-timeline.mjs` (overlay styling)

**Interfaces:**
- Examples (each with `expected` metadata incl. sub-beats, intervals in samples at its `sampleRate`):
	1. `Kick 117` (from Task 3) — beats every 4096.
	2. `Half-time 58.6` — `t % 8192 < 64 ? 200 : 0`, beats every 8192.
	3. `Kick + hats` — `t % 4096 < 64 ? 200 : t % 2048 < 32 ? 80 : 0`, beats every 4096, subBeats every 2048 (level 0.4).
	4. `Explosions` (corpus hash `c13691a719aaeee7e82ed11e7b4739b9`, 8 kHz, loop 8192) — grid-derived expected.
	5. `4) CAT-GIRL` (hash `7d1ade7df3edf338f32646416d0a000c`, 8 kHz, CUTOFF 129000) — grid-derived expected.
	6. One Floatbeat or Funcbeat example with a steady pulse (pick from `data/library` floatbeat bucket during implementation; grid-derived expected).
- Overlay: expected markers drawn as level-scaled envelope-shaped ticks; detected markers overlaid per detector row; hit (within ±50 ms) green, missed-expected red, extra-firing orange.

- [x] **Step 1: Expand `LAB_EXAMPLES`** (grid-derived expecteds computed at module load via `computeBeatGrid`, cached).
- [x] **Step 2: Overlay styling** in the timeline (hit/miss/extra coloring).
- [x] **Step 3: Verify in stubbed browser**: dropdown switches examples, markers re-render, scoring updates. Commit: `feat: cat-lab examples with expected-beat metadata, hit/miss overlay`.

### Task 7: Full gate + ship

- [x] **Step 1: Full gate**: all five audits pass; `npx eslint .` new-file clean, modified files at/below baseline; `npm start` rebuild committed with `src/`.
- [x] **Step 2: Stubbed-browser pass** over `cat-lab.html` and the main app (cat toggles, combo cycles to Bytebeat default, no console errors).
- [x] **Step 3: Commit** any remaining changes; update `.superpowers/sdd/…/progress.md`.
- [x] **Step 4: Ask Ray to approve merge**; then ff-merge `analysis/fyn` → `main` in `~/opencode/bytebeat-radio`, push, verify deploy, confirm `build/cat-lab.js` and the new combo are live.
- [x] **Step 5: Real-audio verification is Ray's**: lab in Chrome with the example list — cat locks to the grid, expected/detected overlay agrees.
