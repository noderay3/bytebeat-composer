# Cat controls simplify + bytebeat tempo fix — design

Date: 2026-12-14
Status: approved (Ray, 2026-12-14)

## Intent

One gesture (detector toggle), one setting (engine), and a cat that
dances at musical tempo on bytebeat tracks. Replaces the 12-combo
long-press cycle, which was tedious and — since the engines measure
near-identical in practice — offered little real choice.

## Decisions made with Ray

- Long-press toggles **pulse ↔ bytebeat only** (hybrid/spectral leave
  the app UI; hybrid lives on as bytebeat's internal fallback,
  spectral stays available in cat-lab).
- Bytebeat dance-speed fix via **octave-match against the pulse
  detector when locked**, threshold fallback otherwise.
- Engine selection moves to the settings menu, default Classic v1.

## Changes

### 1. Detector toggle

- Long-press 🐱 toggles pulse ↔ bytebeat; toast shows the active
  detector. Default pulse.
- Storage: `coderadio.cat.det` (`'pulse'` | `'bytebeat'`). The COMBOS
  array and `coderadio.cat.combo.v4` key are removed (v4 key deleted
  on init alongside the older orphans).
- `COMBOS`/`comboIdx`/`_cycleCombo` replaced by a `det` field and a
  toggle method.

### 2. Engine setting

- Settings modal cat section gains a **Dance engine** select:
  Classic v1 (default) / Groove v2 / Expressive v3.
- Persisted as `coderadio.cat.engine` (`'v1'` | `'v2'` | `'v3'`),
  applied live via a vibing-cat setter.
- cat-lab keeps its existing det/engine selectors (dev tool).

### 3. Bytebeat tempo fix (octave-match)

The stored grid's phase-locking is untouched — only the *reported*
dance tempo (`estimatedBPM`) is octave-scaled:

- The pulse detector updates every frame even when bytebeat is the
  active detector (the app currently updates only the active one;
  cat-lab already updates all). When pulse is locked
  (`beatPredictionConfidence >= 0.5`), its `estimatedBPM` is forwarded
  to the bytebeat detector as a tempo hint each frame.
- `BytebeatDetector` picks the grid octave k ∈ {½, 1, 2} minimizing
  `|k·gridBPM − hint|`, with 10 % hysteresis (switch only if the new k
  is ≥ 10 % closer) so a wobbling hint can't flutter the octave.
- No fresh hint → fallback rule: grid BPM < 100 → k = 2, else k = 1.
  (Corpus grid BPM median is 73 and bimodal — 50–80 cluster is
  half-tempo loop periods, 110–170 cluster is true beat rate.)
- Accepted edge: the engines' ">200 BPM → halve" clamp still caps the
  result; frantic dancing stays capped.

### 4. Tooltips

- Cat button title rewritten for the new gesture.
- Help-modal cat entry updated (currently says "6 combos" — stale).
- Titles added to the settings-modal pulse controls.
- Sweep all toolbar/settings controls for missing titles.

## Non-goals

- No engine behavior changes (V2/V3 stay as-is; see the engine
  comparison of 2026-12-14 — they measure near-identical).
- No grid recomputation; stored grids stay as shipped.
- Hybrid/spectral not re-exposed in the app UI.

## Open items left to the builder

- Exact pulse-lock threshold (0.5 proposed) and hysteresis margin
  (10 % proposed) — tunable constants, pick sane values.
- Where the octave logic lives: inside `BytebeatDetector` (chosen —
  per-detector state, engines stay untouched).
