# PulseDetector — Design

Date: 2026-12-13
Status: approved approach (Ray), design doc for build
Worktree: `~/opencode/bytebeat-radio-fyn` (branch `analysis/fyn`)

## Intent and why

The cat's dance quality on tracks *without* a stored beat grid is limited
by the two general detectors, and the new batch eval harness
(`scripts/eval-detectors.mjs`, FFT calibrated byte-exact against Chrome)
puts numbers on it. Over 300 corpus tracks scored against stored beat
grids:

| metric (median) | hybrid | spectral |
|---|---|---|
| phase-lock R (1.0 = perfect) | 0.06 | 0.04 |
| **danceable** (locks ≤10 s, holds, right multiple) | **1%** | **0%** |
| tempo on a correct multiple of the true beat | 45% | 53% |
| firing regularity | 0.59 | 0.78 |

The failure mode is precise: both detectors fire on essentially *every
onset* (subdivision level — hats, fills, bin wobble), not on the beat.
On a 1 beat/s track spectral fires ~5×/s (recall 0.80, precision 0.16).
For a dancing cat, extra firings are the worst failure: each one yanks
the bob's phase mid-motion. Meanwhile regularity is decent — the onset
stream is metronomic, just at the wrong rate and phase. The raw material
is there; what's missing is pulse selection and phase discipline.

A deep review of both detectors (2026-12-13 session) also found dead
code and untuned paths: hybrid's entire cumulative score never drives
any decision, mid onsets are thresholded against the *bass* history,
style inference (`inferStyle`) is never called by any engine, and the
high-band click confirmation systematically rejects onsets on 8 kHz-
rendered bytebeat (no program content above 4 kHz).

**The merge:** spectral's tempo engine (continuous autocorrelation →
comb-filtered tempo histogram — runs whether or not beats fire, survives
stalls) + hybrid's onset front-end (SuperFlux max filter — the best
spurious-onset suppressor) + a **phase oscillator** replacing both
detectors' ad-hoc predictive-fire paths.

## Goals

1. **One new detector, `PulseDetector`** — clean rewrite in
   `src/dance/groove-detector.mjs`, same duck-typed interface as the
   existing detectors so engines, combos, and the lab drop it in
   unchanged. New outputs: `beatPhase` (0..1) and `timeToNextBeat`.
2. **Measurably better on the corpus**: batch-eval danceable ≥ 60%
   (baseline 1%), precision ≥ recall, zero stall buckets, tempo on a
   correct multiple ≥ 90%.
3. **User-tweakable parameters** via the existing `configure()` pattern,
   persisted alongside `STORAGE_COMBO` in `vibing-cat.mjs` and exposed
   in the radio-mode settings UI: sensitivity, min/max BPM, subdivision
   (auto/half/double), predictive strength.
4. **The lab drives tuning**: det dropdown gains `groove`; batch eval
   gates every tuning change.

## Non-goals

- No changes to `HybridDetector` / `BeatDetector` behavior (they remain
  as fallbacks and baselines); dead code inside them is left for a
  separate cleanup.
- No ML, no new runtime dependencies.
- No changes to the dance engines this round (the new `beatPhase` output
  is additive; engines may adopt it later).
- No changes to vendored bundles or the sprite atlas.

## Anti-goals (failure modes)

- The cat must not get worse on tracks the current detectors handle:
  acceptance includes no regression on the top-decile baseline tracks.
- Defaults must equal the calibrated constants so existing audits pass
  unchanged.
- The detector must not depend on bytebeat-specific knowledge (loop
  length hints are an optional boost, never a requirement).

## Architecture

Stages, in signal order:

1. **Spectrum loader** — dB→linear, floored at `minDecibels`; band edges
   derived in Hz from `sampleRate`/`fftSize` (fixes the hardcoded-bin
   bug); log compression `log(1 + γ·mag)` for level robustness on
   quantized 8-bit waveforms.
2. **ODF** — SuperFlux max-filtered (±3 bins) half-wave-rectified flux,
   summed per band (bass / mid / high). One mixed ODF (`bass + 0.3·mid`)
   feeds tempo; per-band fluxes feed onset confirmation and style.
3. **Adaptive threshold** — BTrack centered moving mean + offset, per
   band (spectral's cleaner separation; fixes hybrid's bass-polluted mid
   threshold). Absolute floor `minFlux` on the undivided dB→linear scale.
4. **Onset candidates** — band flux > threshold + floor; tempo-adaptive
   cooldown `max(base, 0.6 × interval)` (hybrid's, fixes the slow-tempo
   double-fire); high-band click confirmation **auto-disabled** when the
   high band's running peak is persistently negligible (detects 8 kHz
   renders); mid-gate window scaled to the beat interval, not a fixed
   0.6 s (fixes hi-hat-driven tracks being unable to contribute).
5. **Tempo** — interval-median bootstrap for the first ~2 s, then the
   autocorrelation tempo histogram (comb-filtered, 4 harmonics, log-normal
   prior, parabolic peak) as the single authority. Octave/subdivision
   decisions read histogram energies only — one arbiter, no oscillation.
   Optional `loopLengthSamples` hint boosts candidates whose period
   divides the loop length (bytebeat superpower, off by default).
6. **Phase oscillator (the new core)** — period + phase flywheel;
   confirmed onsets correct phase with gain scaled by tempo confidence;
   `isBeat` fires on oscillator crossings when an onset lands in-window,
   or when confidence is high and no onset contradicts. Produces
   drift-free firings between onsets, kills the double-fire class, and
   yields `beatPhase` for free.
7. **Style** — `kickDensity` / `snareProminence`, one definition each;
   outputs kept for interface compatibility (engines ignore them today).
8. **Downbeat** — mod-4 counter as today; meter inference is a possible
   later add.

### User-tweakable parameters (defaults = current calibrated constants)

| param | meaning | default |
|---|---|---|
| `sensitivity` | threshold offset multiplier | 1.0 |
| `minFlux` | absolute onset floor | 0.005 |
| `cooldown` | base refractory seconds | 0.15 |
| `minBPM` / `maxBPM` | tempo search clamp | 40 / 220 |
| `subdivision` | `auto` / `half` / `double` / `integer-only` | `auto` |
| `predictive` | oscillator fires without onset support | 1.0 (0 = off) |

## Evaluation

- **Primary metric: danceable %** (locks to R > 0.6 within 10 s, holds
  to 30 s, tempo within 0.15 of an integer multiple, no stall buckets) —
  the number that maps to "the cat looks like it's dancing in time".
- **Secondary:** multiple-aware P/R/F at ±50 ms (comparability with the
  live lab), firing regularity, time-to-lock distribution, tempo-multiple
  error.
- **Gate:** every tuning change re-runs `scripts/eval-detectors.mjs`;
  accept only if danceable % improves and no regression on top-decile
  baseline tracks. Live lab (`cat-lab.html`, det: groove) confirms
  behavior on real audio before ship.
- Batch eval caveat: live-lab markers carry context latency the batch
  doesn't; compare batch-to-batch, use the lab for directional checks.

## Future direction: dynamic per-track compensation (phase 2)

Tuning that helps some tracks can hurt others. Rather than one global
parameter set, the detector can compensate per track on the fly:

- **Ensemble + arbiter**: run 2–3 parameter profiles concurrently
  (detector state is a few hundred floats — cheap) and switch to the
  profile with the best live phase-lock R / regularity. Self-tuning per
  track, no ML.
- **Feedback adaptation**: nudge `sensitivity` / `subdivision` at
  runtime from the detector's own confidence signals.

Batch eval validates both cheaply (run the ensemble offline, compare
danceable % against single-profile). Not in scope for the first build.

## Interface

Same duck type as `HybridDetector`/`BeatDetector`:
`isBeat, estimatedBPM, bassEnergy, midEnergy, trebEnergy, isDownbeat,
beatInBar, kickDensity, snareProminence, beatPredictionConfidence,
vibeIntensity, lastBeatTime` plus new `beatPhase`, `timeToNextBeat`.
Constructor `(sampleRate)`, `configure(partial)`, `update(analyser, dt,
now)`, `reset()`. Wiring: `vibing-cat.mjs` combo dropdown gains
`groove` entries; `cat-lab.mjs` det dropdown gains `groove`;
`STORAGE_COMBO` persists the choice.
