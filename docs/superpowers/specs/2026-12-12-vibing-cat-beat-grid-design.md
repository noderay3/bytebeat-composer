# Vibing Cat Beat Grid — Design

Date: 2026-12-12
Status: approved approach (Ray), design doc for build
Worktree: `~/opencode/bytebeat-radio-fyn` (branch `analysis/fyn`)

## Intent and why

The vibing cat's dance quality is limited by its beat detectors. Both are
Swift ports that *infer* tempo from audio spectra at runtime:

- **HybridDetector** (SuperFlux onsets + 181-state Viterbi tempo tracker)
  is sporadic on bytebeat — sparse, aliased spectra with no conventional
  harmonic rhythm trip the flux thresholds and the tempo tracker.
- **BeatDetector** (spectral flux + autocorrelation) stops working after
  a period of time (undiagnosed — state drift or normalization collapse).

Bytebeat gives us something no regular music can: **fully deterministic,
synthesizable audio with knowable rhythmic structure**. We can compute the
true beat grid offline (or on-demand) and phase-lock the cat to it. And
beyond perfect sync, bytebeat serves as a **calibration signal**: known
rhythmic ground truth to tune the general detectors against, so the cat
also improves on non-bytebeat music.

The user's framing: bytebeat-aware detection is the default if it works;
the iterative lab (bytebeat code + expected output vs detector/engine
output) is the tool that makes the general detectors better.

## Goals

1. **Bytebeat-aware detector (default)**: cat phase-locks to a per-track
   beat grid — perfect sync, no drift, works indefinitely.
2. **Beat grid as reusable math**: one pure module computing period+phase
   from bytebeat code or rendered samples; consumed by the lab, the
   analysis corpus, and the runtime detector.
3. **Dedicated test lab page**: bytebeat code in, cat + timeline out,
   showing expected beats vs detector firings vs engine beats, with
   onset-scoring (precision/recall/F-measure) — the iterative workbench.
4. **General-detector improvements**: use the lab's ground truth to
   diagnose and fix the hybrid sporadicness and the spectral stall, so
   the cat works better on non-bytebeat music.

## Non-goals

- No new runtime dependencies (no tempogram libraries, no ML).
- The lab is a developer tool; it does not need to be polished for
  end users or linked into the app UI.
- Perfect dance on arbitrary non-bytebeat music is best-effort — the lab
  improves the detectors, it does not guarantee general-music perfection.
- No changes to vendored bundles (`vendor/`), the sprite atlas, or the
  existing engine ports' animation semantics.

## Anti-goals (failure modes)

- The cat must not get *worse* on tracks without a beat grid — fallback
  behavior must remain the current detectors, unchanged.
- The lab must not share mutable state with the main app (no clobbering
  radio settings, ratings, or localStorage keys of the app).
- The corpus data module must stay slim — beat grids add ~2 numbers per
  track, not per-sample data.

## Constraints

- Browser-only app; rollup bundles from `src/`, committed `build/`.
- Audio path is AudioWorklet (`src/audio-processor.mjs`); the app tracks
  playback position as `byteSample` (sample counter) — the natural
  phase-lock clock.
- Pure JS modules must stay DOM-free so Node audits can import them
  (`src/radio.mjs` pattern).
- Analysis runs are batch Node jobs over `data/library` corpora; results
  in gitignored `analysis-results.json`, slimmed into
  `src/analysis-data.mjs` by `scripts/make-analysis-data.mjs`.
- Worktree rules: commit `src/` + rebuilt `build/` together; audits must
  pass before commits; eslint at/below per-file baseline.

## Approaches considered

**A — Offline beat grid in the corpus only.** Extend the analysis
pipeline to emit beat grids; runtime reads stored grids. Rejected as
sole approach: no grid for editor-pasted code or ∞ tracks, and the lab
needs on-demand grids anyway.

**B — On-demand grid at runtime only.** Compute the grid in-browser when
a track loads. Rejected as sole approach: computed repeatedly, no
corpus-wide data for batch scoring, and the analysis pipeline would not
carry the signal.

**C — Lab-first, no new detector.** Build only the test page and fix the
existing detectors. Rejected: does not deliver perfect sync, which is
the point of bytebeat-awareness.

**Chosen: B + A with the lab built first (C's lab as the validation
tool).** One pure `beat-grid` core with three consumers: the lab page
(live, pasted code), a batch script (corpus grids into analysis data),
and the runtime detector (stored grid → on-demand compute → legacy
detectors as fallback). The lab doubles as the tuning workbench for the
general detectors.

## The design

### 1. `src/dance/beat-grid.mjs` — pure grid math (DOM-free)

```
computeBeatGridFromSamples(samples, sampleRate, opts)
  → { bpm, periodSamples, phaseSamples, confidence } | null
computeBeatGrid(code, { sampleRate, mode, seconds = 30 })
  → renders via compileFormula (src/analysis/eval.mjs), then the above
```

Algorithm:
- Render up to `seconds` of samples (cap ~3 M samples).
- Onset envelope: decimate to ~250 Hz by summing rectified first
  differences per bin; detrend with a moving-average subtraction.
- Autocorrelate the envelope over lags covering 40–220 BPM; parabolic
  interpolation on the peak; check ×2 and ÷2 candidates with a mild
  perceptual bias toward 60–160 BPM (half-time rule from
  `DANCE_BEHAVIOR_SPEC.md`); fold the envelope modulo the chosen lag to
  find the phase bin with maximum energy.
- Confidence: peak prominence vs the autocorrelation mean (0..1). Below
  a floor (tunable, default ~0.15) return null — no rhythm found.

Audits: `scripts/audit-beat-grid.mjs` with synthetic bytebeats of known
structure (kick every 2^12 samples, half-time patterns, silent tracks,
aperiodic noise) asserting exact period/phase recovery.

### 2. `cat-lab.html` + `src/cat-lab.mjs` — the test lab (new rollup bundle `build/cat-lab.js`)

Layout (single page, dev tool):

```
┌──────────────────────────────────────────────────────────┐
│ [mode ▾] [sample rate ▾]  code textarea…     [▶ Play]    │
├──────────────────────────────────────────────────────────┤
│              cat sprite canvas (264 frames)              │
├──────────────────────────────────────────────────────────┤
│ timeline: scrolling onset envelope + markers             │
│   ▼ expected (grid)   ● manual   ▲ spectral   ■ hybrid   │
├──────────────────────────────────────────────────────────┤
│ scoring: spectral P/R/F  hybrid P/R/F  grid confidence   │
└──────────────────────────────────────────────────────────┘
```

- Real audio path: AudioContext + AudioWorklet (same processor as the
  app) so detectors see true output; playhead drives `byteSample`.
- Expected beats: auto from the grid, click-to-add/remove manual markers
  on the timeline; manual markers override the grid in scoring when
  present.
- Detectors run in parallel on the same analyser; their `isBeat` firings
  are marker events on the timeline. Engine beat events (v3) shown as a
  row beneath.
- Scoring: precision/recall/F-measure with ±50 ms tolerance, computed
  over a sliding window, per detector — ported from the eval-framework's
  ground-truth comparison idea in `~/claude/projectM/tools`.
- The cat animates via the chosen engine so engine behavior is visible
  against the markers.

### 3. `src/dance/bytebeat-detector.mjs` — runtime detector (default)

- Same duck-typed interface as the other detectors (`isBeat`,
  `estimatedBPM`, `bassEnergy`, `midEnergy`, `trebEnergy`, `beatInBar`,
  …) so engines are untouched.
- Beat source: the track's stored grid from `analysis-data.mjs` when
  present; otherwise on-demand `computeBeatGrid(code, …)` computed once
  per track (cached by hash) in the background — the cat keeps dancing
  on the legacy detector until the grid resolves, then crossfades.
- Phase-lock: fires `isBeat` when the app's sample counter
  (`byteSample`) crosses grid beats — `(byteSample - phase) mod period`
  — no audio inference at all. Energy outputs pass through from the
  analyser so engines keep their dynamics inputs.
- `vibing-cat.mjs` wiring: new combo list with `Bytebeat · …` entries
  first; `STORAGE_COMBO` bumped to `.v3` so existing users land on the
  new default. Legacy combos remain selectable.

### 4. `scripts/analyze-beat-grids.mjs` — corpus batch pass

- Separate lightweight pass (does NOT re-run the full analysis): for
  every track, render the first ~30 s, compute the grid, merge
  `beatGrid` into `analysis-results.json`.
- `make-analysis-data.mjs` emits the grid as one slim field
  (`b: { p: periodSamples, h: phaseSamples, c: confidence }`).
- Runs as a background job (~30–60 min estimated, 7 workers); the
  generator and bundle rebuild follow the established flow.

### 5. Lab examples and expected-beat metadata (the step-5 deliverable)

Per Ray: the bar for this round is a **working lab with annotated
examples**, not a detector quality bar. Concretely:

- A small library of example bytebeats with expected-beat metadata:
  markers of where the beats fall and how frequent the intervals are,
  **including sub-beats** (e.g. kick every 2^12 samples, hats at ÷2,
  snare at ÷4) — the metadata indicates how the cat should dance.
- The timeline overlays **expected vs detected** on the same axis —
  overlaid waveform/envelope shapes with marker rows, so agreement and
  disagreement are visible at a glance.
- General-detector fixes (hybrid sporadicness, spectral stall) are
  **follow-up work** driven by what the lab reveals; this round ships
  the lab that makes those diagnoses possible. Fixes must keep the
  existing audits green; new regression cases go into
  `scripts/audit-beat-grid.mjs` or a detector audit as appropriate.

## Settled calls (builder-check rulings)

- **Grid trust gating**: a stored grid is trusted only when its
  confidence ≥ the same floor used at compute time (~0.15). Below it,
  or when no grid exists, the Bytebeat combo falls back to the current
  combo's legacy detector — crossfading at the next grid beat when a
  grid resolves mid-play. Fallback is silent (no toast).
- **Multi-tempo tracks**: one global grid is accepted for this round;
  tempo-change detection is future work. The confidence floor keeps
  weak/wrong grids from hijacking the cat.
- **Ship step**: merge to `main` happens only after Ray approves, per
  established worktree practice — the plan's step 6 ends with *asking*.
- **Lab input**: bytebeat-code-only (Ray confirmed). Real-music
  validation stays manual in the app.

## Build order (for the plan)

1. `beat-grid.mjs` core + audits (synthetic ground truth).
2. Lab page + bundle + timeline/scoring (validates step 1 live).
3. `BytebeatDetector` + vibing-cat wiring + combo default bump.
4. Corpus batch pass + analysis-data fields + regenerate + rebuild.
5. Lab examples with expected-beat metadata (incl. sub-beats) +
   overlaid expected-vs-detected view; general-detector fixes deferred
   to follow-up, informed by the lab.
6. Full gate, ask Ray, merge to `main`, push, live verify.

## Left to the builder

- Exact envelope decimation rate, autocorrelation window lengths, and
  the confidence floor (tune against the synthetic audit set).
- Lab page styling (reuses app CSS variables; no design review needed).
- How the on-demand grid compute is scheduled (idle callback vs
  setTimeout) and its CPU budget.
- Whether engine `beatInBar` can be derived from grid structure or
  stays 0 for the bytebeat detector (engines tolerate 0 today).
