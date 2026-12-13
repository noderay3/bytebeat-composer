# Radio Mode settings + analysis-informed playback — design

Date: 2026-12-11 · Status: approved (Ray, this conversation)
Size: small-to-medium change · Worktree: `bytebeat-radio-fyn` (`analysis/fyn`)

## Intent

Wire the Phase 1 track analysis (1869 tracks: 258 verified LOOP / 1537
PI / 8 CUTOFF, with silenceGap + endSample) into the player: a Radio
Mode settings section that controls auto-advance, silence trimming, and
infinite-track handling; library + player length badges from real data.

## Goals

- One auto-advance brain driven by the new analysis (retire `LOOP_SAMPLES`).
- User control over: loops before advancing, silence trimming, skip-vs-limit
  for infinite tracks.
- Length badges: library rows + player counter area (`m:ss / length`, `∞`).

## Non-goals

- No new analysis runs; consume existing `analysis-results.json`.
- No changes to shuffle weighting, favorites-lock, or type filters.
- No Phase 2 fuzzy-matching work.

## Data plumbing

- New generated module `src/analysis-data.mjs` (committed, built by
  `scripts/make-analysis-data.mjs` from `analysis-results.json`):
  `hash → { kind, periodSamples, endSample, silenceGapSamples }` for all
  1869 tracks. Few hundred KB.
- `LOOP_SAMPLES` (`src/loop-samples.mjs`) retires; `track-list.mjs` and
  `index.mjs` read the new module. `src/loop-samples.mjs` is lab-frozen
  (AGENTS.md) — the generator writes a NEW file; the old one stays until
  integration, consumers switch to the new module.

## Radio Mode settings section (replaces Continuous Play)

```
Radio Mode ────────────────────────────────────
 Auto-advance                    [on]
 Loops before advancing          [ 3 ]
 Trim silence at loop end        [on]
   Skip into silence            [ 1.0 ] sec
 ── non-looping tracks ──
 Skip infinite tracks            [off]
 Time limit on infinite tracks   [ 3600 ] sec
```

- Defaults (approved): auto-advance ON, 3 loops, trim ON, skip-infinite
  OFF, infinite limit 3600 s.
- Dropped knob: minPlaySec ("3 loops" expresses intent; short loops are short).
- maxLoopSec → cap: a single loop longer than the cap plays once, then
  advances (kept behavior, now fed verified periods).
- evolvingMaxSec → "Time limit on infinite tracks", also covers tracks
  with no analysis data (unknown ≡ infinite for radio purposes).
- Skip infinite tracks: shuffle pool = LOOP + CUTOFF only (~14% of corpus).
  Composes with existing rating filters (👎 excluded, ⭐ lock).
- Trim silence: applies to LOOP tracks with silenceGap AND CUTOFF tracks;
  playback stops at `(end − skipSec)` and advances. No analysis data →
  no trimming (graceful). Skip-into-silence default 1.0 s.

## Auto-advance logic (per track, on play)

1. kind LOOP: play `loopsBeforeAdvancing` × period (capped by max-loop
   rule); if trim && silenceGap, effective period ends `skipSec` into
   the silence tail.
2. kind CUTOFF: play to `endSample + skipSec·sr` (trim always applies
   here — the rest is dead silence), then advance.
3. kind PI / unknown: if skip-infinite → don't select; else advance at
   the time limit.
4. Manual ⏭/⏮/stop always overrides timers.

## Length badges

- Library rows (existing badge, new data): LOOP → loop length;
  CUTOFF → audible length; PI/unknown → ∞; silenceGap adds 🔇 to tooltip
  (and badge title). Verified-loop tooltip says "verified loop".
- Player counter area: new read-only span after the time counter showing
  `m:ss / total` (`/ ∞` for PI/unknown), updating on tick and track
  change. Elapsed uses the same m:ss formatting; total = effective end
  (trimmed end for LOOP-with-silence and CUTOFF, period × loops is NOT
  shown — total is the track's own length, not the play plan).

## Approaches considered

- **A (chosen): replace Continuous Play with Radio Mode section**, one
  auto-advance brain on new data. Retires stale `LOOP_SAMPLES`.
- B: keep Continuous Play and add a separate section — two auto-advance
  systems fighting over shuffle; rejected.
- Data: slim committed module (chosen) vs loading the 5.3 MB snapshot at
  runtime — rejected for app weight.

## Left to the builder

- Exact CSS for the new settings rows and player span (match existing).
- Persistence keys under the existing `coderadio.*` localStorage scheme.
- Audit tests: radio queue logic (skip-infinite pool), duration math
  (loops × period, trim offsets), badge rendering. DOM-free logic stays
  in `radio.mjs` / pure modules per repo conventions.
