# PulseDetector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the two underperforming general beat detectors with one merged detector (`PulseDetector`) that phase-locks the vibing cat to the music's beat, validated by a batch eval harness against 300 corpus tracks.

**Architecture:** SuperFlux max-filtered onset front-end (from hybrid) → per-band adaptive thresholds (from spectral) → autocorrelation tempo histogram as the single tempo authority (from spectral) → a phase oscillator that fires `isBeat` on flywheel crossings corrected by onsets (new). Same duck-typed detector interface, plus `beatPhase`/`timeToNextBeat`. User knobs via `configure()`.

**Tech Stack:** Plain ES modules (browser + Node), no new dependencies. Node audits import the detector directly with a synthetic analyser; batch eval uses the calibrated FFT in `src/analysis/fft.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-13-groove-detector-design.md` (note: the spec says "GrooveDetector"; the name changed to **PulseDetector** because engine-v2 is already branded "Groove" — "Groove · Groove v2" would be confusing).

## Global Constraints

- Tabs for indentation; ESLint style per `AGENTS.md` (`max-len` 110, no dangling commas, `arrow-parens: as-needed`). Run `npx eslint .` before committing.
- No new runtime dependencies; no ML.
- `HybridDetector` and `BeatDetector` are NOT modified — they stay as fallbacks/baselines.
- Defaults = the constants below, so behavior is calibrated, not guessed.
- DOM-free logic stays in plain `.mjs` modules importable by Node audits.
- Commit `src/` and rebuilt `build/` together (never hand-edit `build/`); rebuild with `npm start`.
- Worktree `~/opencode/bytebeat-radio-fyn`, branch `analysis/fyn`. Do not push without Ray's approval.

### Default parameter values (pin these exactly)

```js
sensitivity: 1.0      // multiplier on threshold offset
minFlux: 0.005        // absolute onset floor, undivided dB→linear scale
cooldown: 0.15        // base refractory seconds; adaptive = max(cooldown, 0.6 × beatInterval)
minBPM: 40
maxBPM: 220
subdivision: 'auto'   // 'auto' | 'half' | 'double' | 'integer-only'
predictive: 1.0       // 0 = oscillator never fires without onset support
```

### Detector interface (pin these exactly)

```js
export class PulseDetector {
	constructor(sampleRate, fftSize = 1024)
	configure(opts = {})   // partial; unknown keys ignored
	reset()
	update(analyser, dt, now)   // analyser: { frequencyBinCount, getFloatFrequencyData(buf) }
	// Outputs after each update():
	//   isBeat, estimatedBPM, bassEnergy, midEnergy, trebEnergy,
	//   isDownbeat, beatInBar, kickDensity, snareProminence,
	//   beatPredictionConfidence, vibeIntensity, lastBeatTime,
	//   beatPhase (0..1), timeToNextBeat (seconds, 0..period)
}
```

## Review Focus

- **Silent / constant spectra** (no onsets at all): must produce zero firings and finite outputs — no NaN leaking into `estimatedBPM`/`beatPhase`. Test in Task 2.
- **Very fast tempos above `maxBPM`** (e.g. a 256 BPM grid): detector clamps to 128 BPM, which is a *valid integer multiple* — the eval's tempo check and the detector's subdivision logic must treat clamped-octave as correct, not failure. Test in Task 3.
- **Variable frame rate** (tab throttling, ProMotion 120 Hz): `update()` receives irregular `dt`; period/phase math must be time-based, never frame-count-based. Test in Task 4.
- **Analyser smaller than expected** (`frequencyBinCount` < `fftSize/2`): must floor cleanly at the available bins, no stale-magnitude diffs, no throw. Test in Task 1.
- **Non-finite spectra** (a fake analyser emitting `Infinity`/`NaN` bins): one bad frame must not poison accumulated state. Test in Task 1.

---

### Task 1: Skeleton + spectrum loader

**Files:**
- Create: `src/dance/pulse-detector.mjs`
- Create: `scripts/audit-pulse-detector.mjs` (scaffolding: `test`/`ok`/`runAll` helpers copied from `scripts/audit-beat-grid.mjs`)

**Interfaces:**
- Produces: `PulseDetector` class with constructor/`configure`/`reset`/`update` per the interface block above. After Task 1, `update()` loads magnitudes and computes band energies but always leaves `isBeat = false`.
- Band edges derived in Hz from `sampleRate`/`fftSize`: bass 0–250 Hz, mid 250–2000 Hz, high 2000 Hz– Nyquist (fixes the hardcoded-bin bug). Log compression `log(1 + γ·mag)` with γ = 20 on linear magnitudes before band summation.

- [ ] **Step 1: Write failing tests** in `scripts/audit-pulse-detector.mjs`:
  - `pulse: outputs are finite on silent input` — feed a constant `-160` dB spectrum for 600 frames; assert every output field is a finite number and `isBeat === false`.
  - `pulse: survives a non-finite frame` — feed 100 good frames, one frame with `Infinity` in every bin, 100 more good frames; assert outputs stay finite throughout.
  - `pulse: band edges scale with sampleRate` — construct at 48000 and at 44100; feed a full-scale sine at 300 Hz (mid band at both rates) and assert `midEnergy > bassEnergy` after the frame.
  - `pulse: handles analyser smaller than fftSize/2` — analyser with `frequencyBinCount: 256`; 300 frames; no throw, finite outputs.
- [ ] **Step 2: Run** `node scripts/audit-pulse-detector.mjs` — expect FAIL (module not found).
- [ ] **Step 3: Implement** the skeleton in `src/dance/pulse-detector.mjs`: state init per the defaults block, `_loadMagnitudes` (dB→linear floored at `analyser.minDecibels ?? -100`, log compression, Hz-derived band sums with running-peak normalization attack 0.4 / decay 0.08), `configure`, `reset`. `update()` calls `_loadMagnitudes` then returns with `isBeat = false`.
- [ ] **Step 4: Run** the audit — expect PASS (4 tests).
- [ ] **Step 5: Commit** `feat: pulse detector skeleton + spectrum loader`.

### Task 2: SuperFlux ODF + thresholds + onset candidates

**Files:**
- Modify: `src/dance/pulse-detector.mjs`
- Modify: `scripts/audit-pulse-detector.mjs`

**Interfaces:**
- Consumes: Task 1's `_loadMagnitudes`.
- Produces: internal `_bassFlux/_midFlux/_highFlux` per frame; internal onset-candidate booleans; `lastBeatTime` (seconds, from `now`); `kickDensity`/`snareProminence` (each ONE definition: fraction of detected beats that are bass-led / fraction of mid onsets with high-band co-occurrence, over a 4 s window).
- SuperFlux max filter: ±3 bins on the *previous* frame's magnitudes before differencing (port from `hybrid-detector.mjs:218-227`).
- Thresholds: BTrack centered moving mean over a 32-frame history, offset `0.005 × sensitivity`, per band, plus the `minFlux` absolute floor.
- Onset candidate: `bassOnset || (midOnset && midAllowed)` where `midAllowed` window = `max(0.6 × beatInterval, 0.15) × 4` seconds since last bass onset (interval-scaled, fixes the fixed 0.6 s bug).
- Cooldown: `max(this.cooldown, 0.6 × beatInterval)` seconds between accepted onsets.
- High-band click confirmation: only when the high band's running peak exceeds `1e-4`; otherwise skipped (auto-disable for 8 kHz renders).

- [ ] **Step 1: Write failing tests**:
  - `pulse: fires on 117 BPM kick train` — the `makeKickAnalyser` synthetic from `scripts/audit-beat-grid.mjs:317-339` (copy it into this audit file); 30 s at 60 fps; assert firings ≥ 70% of 117/60×30 within ±50 ms of kick times.
  - `pulse: no double-fire at slow tempo` — same analyser at 60 BPM (beatPeriod 1.0 s); assert precision ≥ 0.9 (firings within ±50 ms of kicks / total firings).
  - `pulse: fires on 8 kHz-style spectrum` — kick analyser variant with all bins above bin 85 (≈4 kHz) at −160 dB (no high-band content); assert firings ≥ 70% of expected.
  - `pulse: silent input produces zero firings` (extends Task 1's silent test with the onset path live).
- [ ] **Step 2: Run** — expect the new tests FAIL.
- [ ] **Step 3: Implement** the ODF, per-band histories/thresholds, candidate logic, cooldown, click auto-disable, style tallies.
- [ ] **Step 4: Run** — expect PASS (8 tests total).
- [ ] **Step 5: Commit** `feat: pulse ODF + adaptive thresholds + onset candidates`.

### Task 3: Tempo engine — histogram authority

**Files:**
- Modify: `src/dance/pulse-detector.mjs`
- Modify: `scripts/audit-pulse-detector.mjs`

**Interfaces:**
- Produces: `estimatedBPM` (authoritative after ~2 s bootstrap), `beatPredictionConfidence` (0..1, from histogram peak prominence), internal `beatInterval` seconds consumed by Task 4's oscillator.
- Port from `beat-detector.mjs`: 512-tick ODF ring → autocorrelation → comb-filtered (4 harmonics, weight 0.5) tempo histogram with log-normal prior (center 120, σ 0.9), decay 0.92, recompute every 30 frames (~0.5 s), parabolic peak interpolation. Interval-median bootstrap (recent/full blend, drift 0.05) for the first 2 s. Octave/subdivision arbitration reads histogram energies ONLY (`_resolveSubdivision` port, but the result feeds the histogram blend — no instant ×2/÷2 flips of `estimatedBPM`; fixes S4).
- Optional `configure({ loopLengthSamples })`: boost histogram candidates whose period divides the loop length (off by default).

- [ ] **Step 1: Write failing tests**:
  - `pulse: BPM converges to 117 ±3%` — kick analyser, 30 s; assert `|estimatedBPM − 117| / 117 < 0.03` at t = 30 s.
  - `pulse: clamped octave counts as correct multiple` — analyser with beatPeriod 0.234 s (≈256 BPM, above maxBPM); assert `estimatedBPM` within 3% of 128 (a valid multiple) and `beatPredictionConfidence > 0.3`.
  - `pulse: tempo survives a detection gap` — kick analyser 10 s, then 10 s of −160 dB silence, then 10 s of kicks; assert firings resume within 2 s of audio resuming and `estimatedBPM` returns to within 5% of 117 by t = 30 s.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement** the tempo engine.
- [ ] **Step 4: Run** — expect PASS (11 tests).
- [ ] **Step 5: Commit** `feat: pulse tempo histogram authority`.

### Task 4: Phase oscillator + full output interface

**Files:**
- Modify: `src/dance/pulse-detector.mjs`
- Modify: `scripts/audit-pulse-detector.mjs`

**Interfaces:**
- Produces: `isBeat` (fires on oscillator crossing when an onset is in-window, or when `beatPredictionConfidence × predictive` high and no onset contradicts), `beatPhase` (0..1), `timeToNextBeat`, `isDownbeat`, `beatInBar` (mod-4 counter, reset on bass flux > 1.5× mean), `vibeIntensity`, `bassEnergy/midEnergy/trebEnergy` (already from Task 1). Onset phase correction: gain = `0.3 × beatPredictionConfidence`, clamped to ±0.25 of the period per correction.
- The oscillator REPLACES predictive-fire: no separate `1.2 × interval` overdue path (fixes S1 double-fire class).

- [ ] **Step 1: Write failing tests**:
  - `pulse: firings phase-lock to kick train` — 117 BPM analyser, 30 s; circular resultant length R of firing phases > 0.9; median |offset| < 30 ms.
  - `pulse: beatPhase and timeToNextBeat consistent` — at any frame, `beatPhase ∈ [0, 1)` and `timeToNextBeat ≈ (1 − beatPhase) × beatInterval` within 10 ms.
  - `pulse: irregular dt does not break lock` — same analyser but `dt` jittered ±30% per frame (summing to real time); R still > 0.8.
  - `pulse: predictive 0 disables unsupported firings` — `configure({ predictive: 0 })` on a track with weak onsets (kick level −34 dB); assert firings only occur within ±50 ms of actual kick flux peaks.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement** the oscillator and remaining outputs.
- [ ] **Step 4: Run** — expect PASS (15 tests).
- [ ] **Step 5: Commit** `feat: pulse phase oscillator + full detector interface`.

### Task 5: Batch eval integration + first corpus numbers

**Files:**
- Modify: `scripts/eval-detectors.mjs` (add `'pulse'` to the `DETS` array; import `PulseDetector`)
- Modify: `.gitignore` (add `eval-*.json`)

**Interfaces:**
- Consumes: `PulseDetector` per the interface block; eval harness from `scripts/eval-detectors.mjs` unchanged otherwise.

- [ ] **Step 1: Add `'pulse'`** to `DETS` and the detector factory in `scripts/eval-detectors.mjs`.
- [ ] **Step 2: Run** `node scripts/eval-detectors.mjs --limit 300 --out eval-pulse-v1.json` — record pulse's danceable %, R med, tempo-multiple-ok vs the hybrid/spectral baseline (1%/0%).
- [ ] **Step 3: Sanity-check** the worst-R list — if pulse scores *below* baseline on tracks hybrid handles fine, debug before tuning (harness is validated; trust it).
- [ ] **Step 4: Commit** `feat: eval pulse detector on corpus` (script change only; results json stays untracked).

### Task 6: Tuning iterations to gate

**Files:**
- Modify: `src/dance/pulse-detector.mjs` (constants only unless a bug emerges)
- Modify: `scripts/audit-pulse-detector.mjs` (update assertions if a tuned constant changes a test's expectation — keep tests honest, never weaken)

**Interfaces:**
- Consumes: eval harness + audit suite as the gate.

- [ ] **Step 1: Run the tuning loop** — each iteration: hypothesize → change ONE constant → `node scripts/eval-detectors.mjs --limit 300 --out eval-pulse-vN.json` → compare danceable %, R med, precision-vs-recall, top-decile regression. First hypotheses, in order: threshold offset (0.005 → 0.003/0.008), ODF mix (bass + 0.3·mid → bass + 0.5·mid), prior center (120 → 110), cooldown base (0.15 → 0.12), phase-correction gain (0.3 → 0.2/0.5).
- [ ] **Step 2: Stop when** danceable ≥ 60%, precision ≥ recall on median, zero stall buckets, and no track in the baseline top decile (by R) regresses below 0.8× its baseline R. If the gate stalls below 60% after ~8 iterations, stop, record the best config, and report to Ray with the worst-offender analysis — do not ship an unexplained regression.
- [ ] **Step 3: Re-run the full audit** `node scripts/audit-pulse-detector.mjs` — 15/15.
- [ ] **Step 4: Commit** each accepted iteration separately: `tune: <constant> <old>→<new>, danceable X%→Y%`.

### Task 7: Lab + app wiring + settings knobs

**Files:**
- Modify: `src/cat-lab.mjs` (import; `this.pulseDet`; parallel update at `:384-395`; marker row `'pulse'`; `_selectedDetector()` case at `:361-363`; scoring row loop at `:276`)
- Modify: `src/cat-lab-timeline.mjs` (add `pulse` row)
- Modify: `cat-lab.html` (det dropdown option)
- Modify: `src/vibing-cat.mjs` (import; `this._pulseDet = new PulseDetector(sr)` at `:192-193`; three combos `Pulse · Expressive v3` / `Pulse · Groove v2` / `Pulse · Classic v1` after the Spectral entries at `:43-45`; `_detectorFor` case at `:206-207`; apply stored settings via `configure()` on init)
- Modify: `index.html` (settings section for pulse knobs, following the existing `coderadio-setting-*` row pattern)
- Modify: `src/index.mjs` or the existing settings wiring (persist `coderadio.cat.pulse.sensitivity|minFlux|cooldown|minBPM|maxBPM|subdivision|predictive` to localStorage; apply via `configure()` on change and on init)

**Interfaces:**
- Consumes: `PulseDetector` interface; `STORAGE_COMBO` persistence unchanged (combo list grows by 3 — existing stored indexes stay valid because new entries are appended).

- [ ] **Step 1: Wire the lab** — det dropdown gains `pulse`; markers + scoring row appear; verify with the stubbed-browser recipe (reload, patch worklet getter, `import('/build/cat-lab.js?bust=' + Date.now())`) that pulse markers render on a corpus track.
- [ ] **Step 2: Wire the app** — combos + detector lifecycle; long-press cycles 9 combos.
- [ ] **Step 3: Settings UI** — five controls (sensitivity slider 0.5–2.0, min/max BPM number inputs, subdivision select, predictive slider 0–1); persisted; applied via `configure()`; defaults render when no stored value.
- [ ] **Step 4: Verify** `npx eslint .` clean and `node scripts/audit-radio.mjs` still 52/52 (settings persistence must not break radio settings).
- [ ] **Step 5: Commit** `feat: pulse detector in lab + app + settings knobs`.

### Task 8: Full gate + rebuild + ledger

**Files:**
- Modify: `build/` (via `npm start` — never by hand)
- Modify: `.superpowers/sdd/2026-12-13-pulse-detector/progress.md` (create; ledger pattern from the beat-grid SDD dir)

- [ ] **Step 1: Run the full gate**: `node scripts/audit-pulse-detector.mjs` (15), `node scripts/audit-beat-grid.mjs` (16), `node scripts/audit-radio.mjs` (52), `node scripts/audit-analysis.mjs` (69), `node scripts/audit-track-card.mjs` (8), `node scripts/audit-legend.mjs` (62), `npx eslint .` (pulse files clean; `beat-detector.mjs` stays at its 17-error baseline).
- [ ] **Step 2: Rebuild** `npm start` and commit `src/` + `build/` together: `feat: pulse detector — merged general beat detector (danceable X% vs 1% baseline)`.
- [ ] **Step 3: Write the progress ledger** and commit it.
- [ ] **Step 4: Report to Ray** with the final eval table; ship (merge to `main` + push) only after his real-audio verification in Chrome and explicit approval.
