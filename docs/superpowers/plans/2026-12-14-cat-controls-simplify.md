# Cat Controls Simplify + Bytebeat Tempo Fix — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Long-press 🐱 toggles pulse ↔ bytebeat; dance engine moves to settings; bytebeat detector reports an octave-corrected dance tempo so the cat dances at musical speed.

**Architecture:** The octave-selection logic lives in `BytebeatDetector` (per-detector state, engines untouched) as a pure, Node-testable helper plus a `setTempoHint()` input. `vibing-cat.mjs` drops the 12-combo machinery for a detector toggle + persisted engine setting, and keeps the pulse detector updating every frame so it can feed the hint. Settings UI gains an engine select; tooltips and the help modal are updated to match.

**Tech Stack:** Vanilla ES modules, rollup bundle, Node audit scripts (no test framework — audits are plain assertion scripts).

**Spec:** `docs/superpowers/specs/2026-12-14-cat-controls-simplify-design.md`

## Global Constraints

- Tabs for indentation; `npx eslint .` must add no new errors (baseline: ~7300 pre-existing; `index.mjs`/`vibing-cat.mjs` carry ~680 each — match local style, don't reformat).
- `build/` is committed as-is; rebuild with `npm start`, never hand-edit. Commit `src/` + `build/` together.
- DOM-free logic stays importable by Node audits (no DOM references in `bytebeat-detector.mjs`).
- Do not push or merge without Ray's approval; work stays on `analysis/fyn`.
- Pulse-lock threshold: `beatPredictionConfidence >= 0.5`. Hint freshness: 2 s. Hysteresis margin: 10 %. Fallback boundary: grid BPM < 100 → ×2.

## Review Focus

- Pulse never locks (quiet/ambient track) → bytebeat must use the threshold rule, not sit at grid tempo. Test: Task 1 Step 1 (`no hint → threshold`).
- Hint goes stale (pulse loses lock mid-track) → reported tempo must revert to threshold within 2 s, not freeze on the stale octave. Test: Task 1 Step 1 (`stale hint expires`).
- Hint hovers near √2 × gridBPM → octave must not flutter frame-to-frame. Test: Task 1 Step 1 (`hysteresis holds`, `hysteresis releases`).
- User with an old `coderadio.cat.combo.v4` value → init must not throw and must land on pulse default. Test: Task 4 Step 3 (stubbed-browser load of index.html with a v4 value pre-set).
- Engine switched mid-dance → shared engine instances must not crash or NaN the phase. Test: Task 4 Step 2 (audit-radio + pulse audits green; visual check is Ray's).

---

### Task 1: BytebeatDetector octave-scaled reported tempo

**Files:**
- Modify: `src/dance/bytebeat-detector.mjs`
- Create: `scripts/audit-bytebeat-tempo.mjs`

**Interfaces:**
- Consumes: existing `BytebeatDetector` trusted path (`grid.bpm` set at `update()`, line ~83).
- Produces: `setTempoHint(bpm, now)` — records a hint; `update()` ignores hints older than 2 s. Module-level pure export `pickTempoScale(gridBPM, hintBPM, prevScale)` → returns one of `0.5 | 1 | 2` (hysteresis: switch from `prevScale` only if the new scale's distance is ≤ 0.9 × the current one's). Reported `estimatedBPM = scale * grid.bpm` on the trusted path; fallback path unchanged. Constant `TEMPO_FALLBACK_MAX_BPM = 100`.

- [ ] **Step 1: Write the failing audit** `scripts/audit-bytebeat-tempo.mjs` (pattern: `scripts/audit-pulse-detector.mjs` — plain asserts, `pass/fail` tally, exit 1 on failure). Cases:
  - `pickTempoScale(70, 140, 1)` → `2`; `pickTempoScale(140, 140, 1)` → `1`; `pickTempoScale(120, 60, 1)` → `0.5`.
  - Threshold: `pickTempoScale(73, null, 1)` → `2`; `pickTempoScale(120, null, 1)` → `1`.
  - Hysteresis holds: current scale 1, grid 100, hint 155 (scale 2 is ~7 % closer than scale 1's 100 vs 155... verify: |100−155|=55, |200−155|=45 → 45 ≤ 0.9×55=49.5 → switches to 2) — use hint 150 instead: |100−150|=50, |200−150|=50, tie → stays 1. Assert `pickTempoScale(100, 150, 1)` → `1` and `pickTempoScale(100, 160, 1)` → `2` (|200−160|=40 ≤ 0.9×50=45).
  - Detector-level: construct `BytebeatDetector(48000, { getSampleCount: () => 0, getGrid: () => ({ periodSamples: 24000, phaseSamples: 0, confidence: 0.9, bpm: 120 }), fallback: fakeFallback })` with a fake analyser (`frequencyBinCount: 512`, `getFloatFrequencyData`/`getByteFrequencyData` filling silence); call `setTempoHint(240, now)` then `update(fake, 1/60, now)` → `estimatedBPM === 240`; advance `now` by 3 s without refreshing the hint → `estimatedBPM === 120` (stale hint expired, threshold rule: 120 ≥ 100 → ×1).
  - Untrusted path: `confidence: 0.1` grid → `estimatedBPM` comes from the fallback (unchanged behavior).

- [ ] **Step 2: Run audit to verify it fails**

Run: `node scripts/audit-bytebeat-tempo.mjs`
Expected: FAIL (`pickTempoScale` not defined / `setTempoHint` not a function)

- [ ] **Step 3: Implement** in `src/dance/bytebeat-detector.mjs`: the pure `pickTempoScale` export, `setTempoHint(bpm, now)`, hint-freshness check in `update()`, and `this.estimatedBPM = scale * grid.bpm` replacing `this.estimatedBPM = grid.bpm`. Keep `beatInBar`/`isDownbeat` derivation on the raw grid beat index (unchanged).

- [ ] **Step 4: Run audit to verify it passes**

Run: `node scripts/audit-bytebeat-tempo.mjs && node scripts/audit-radio.mjs 2>&1 | tail -1`
Expected: all pass; radio 52/52

- [ ] **Step 5: Commit**

```bash
git add src/dance/bytebeat-detector.mjs scripts/audit-bytebeat-tempo.mjs
git commit -m "feat: bytebeat detector octave-matches dance tempo to pulse hint"
```

---

### Task 2: vibing-cat — detector toggle, engine setting, pulse hint feed

**Files:**
- Modify: `src/vibing-cat.mjs`

**Interfaces:**
- Consumes: `setTempoHint(bpm, now)` from Task 1; `PulseDetector.beatPredictionConfidence`/`estimatedBPM` (existing).
- Produces: `toggleDetector()` (long-press target), `setEngine(v)` / `getEngine()` for the settings UI (Task 3). Storage keys: `coderadio.cat.det` (`'pulse'` default), `coderadio.cat.engine` (`'v1'` default). `this.det` field; `_currentDetector()`/`_currentEngine()` read fields instead of COMBOS. COMBOS array, `comboIdx`, `cycleCombo`, `STORAGE_COMBO` all removed; `coderadio.cat.combo.v2`/`v3`/`v4` removed on init.

- [ ] **Step 1: Replace combo machinery.** `this.det` (default `'pulse'`, restored from `coderadio.cat.det` when valid); `toggleDetector()` flips it, persists, toasts `'Pulse detector'` / `'Bytebeat detector'`, logs. Long-press timeout calls `toggleDetector()`. Delete COMBOS, `comboIdx`, `cycleCombo`, `STORAGE_COMBO`; add the three `removeItem` calls for retired combo keys in the init try-block.

- [ ] **Step 2: Engine setting.** `this.engine` (default `'v1'`, restored from `coderadio.cat.engine` when valid); `setEngine(v)` validates v ∈ {v1, v2, v3}, persists, assigns; `getEngine()` returns it; `_currentEngine()` maps `v3`→`_engV3`, `v2`→`_engV2`, else `_engV1`.

- [ ] **Step 3: Pulse always-on + hint feed.** In `_loop()`: always `this._pulseDet.update(this._analyser, dt, now)` in addition to the active detector; when `this.det === 'bytebeat'` and `this._pulseDet.beatPredictionConfidence >= 0.5` and `this._pulseDet.estimatedBPM > 0`, call `this._byteDet.setTempoHint(this._pulseDet.estimatedBPM, now)`.

- [ ] **Step 4: Verify no stragglers + audits still green**

Run: `grep -rn "COMBOS\|comboIdx\|cycleCombo\|STORAGE_COMBO" src/ scripts/` (expect no matches) and `node scripts/audit-radio.mjs 2>&1 | tail -1`
Expected: no matches; 52/52

- [ ] **Step 5: Commit**

```bash
git add src/vibing-cat.mjs
git commit -m "feat: cat long-press toggles pulse/bytebeat; engine moves to settings"
```

---

### Task 3: Settings UI — engine select + tooltips + help modal

**Files:**
- Modify: `index.html`, `src/index.mjs`

**Interfaces:**
- Consumes: `vibingCat.setEngine(v)` / `getEngine()` from Task 2.
- Produces: settings control `setting-cat-engine` (select, options `v1`/`v2`/`v3` labeled Classic/Groove/Expressive), bound in `_setupSettingsModal`, rendered from storage in `_syncSettingsModal`.

- [ ] **Step 1: index.html.** In the cat settings section (after the "Cat: Pulse detector" block, before the pulse rows): a `coderadio-num-row` with label "Dance engine" and `<select id="setting-cat-engine" class="coderadio-midi-select" title="Dance engine for the vibing cat">` with the three options. Update the pulse-section desc (currently says `🐱 long-press → "Pulse · …" combos`) to describe the new gesture. Rewrite the 🐱 button title to: `Vibing cat — click to toggle; long-press to switch beat detector (pulse ↔ bytebeat)`. Help modal cat entry (line ~54): `Vibing cat. Click toggles; long-press switches the beat detector (pulse ↔ bytebeat). Dance engine is in Settings.` Add `title` attributes to the pulse controls (sensitivity: `Onset threshold multiplier — higher = fewer, stronger beats`, predictive: `Keep bobbing through quiet stretches`, subdivision: `Tempo octave preference`, min/max BPM: `Tempo search range`).

- [ ] **Step 2: index.mjs.** In `_setupSettingsModal`: bind `setting-cat-engine` change → `vibingCat.setEngine(el.value)`. In `_syncSettingsModal`: set the select's value from `vibingCat.getEngine()`.

- [ ] **Step 3: Verify + commit**

Run: `npx eslint src/index.mjs 2>&1 | grep -c error` (expect 682, the baseline) and `node scripts/audit-radio.mjs 2>&1 | tail -1` (52/52)

```bash
git add index.html src/index.mjs
git commit -m "feat: dance engine setting + tooltip refresh for new cat gesture"
```

---

### Task 4: cat-lab hint feed + rebuild + full gate

**Files:**
- Modify: `src/cat-lab.mjs`
- Modify: `build/` via `npm start`

**Interfaces:**
- Consumes: `setTempoHint(bpm, now)` (Task 1); lab's existing `pulseDet`/`byteDet` and its `_loop` that already updates all four detectors.

- [ ] **Step 1: cat-lab `_loop`.** After the four detector updates, when the `lab-det` select value is `'bytebeat'` and `this.pulseDet.beatPredictionConfidence >= 0.5` and `this.pulseDet.estimatedBPM > 0`, forward `this.byteDet.setTempoHint(this.pulseDet.estimatedBPM, now)`.

- [ ] **Step 2: Full gate.**

Run: `npm start && node scripts/audit-bytebeat-tempo.mjs 2>&1 | tail -1 && node scripts/audit-pulse-detector.mjs 2>&1 | tail -1 && node scripts/audit-radio.mjs 2>&1 | tail -1 && node scripts/audit-legend.mjs 2>&1 | tail -1 && npx eslint src/cat-lab.mjs src/dance/bytebeat-detector.mjs scripts/audit-bytebeat-tempo.mjs`
Expected: all audits pass, eslint clean on touched files

- [ ] **Step 3: Stubbed-browser smoke check** (recipe from the pulse session: fresh port, patch `AudioContext.prototype.audioWorklet` + `AudioWorkletNode` stub, import `/build/cat-lab.js`, `window.catLab`): select a corpus track, play with det=bytebeat, feed the synthetic kick train to the fake analyser, confirm `byteDet.estimatedBPM` lands on the octave nearest the pulse estimate and the cat animates. Also load `index.html` in a stubbed tab with `localStorage['coderadio.cat.combo.v4'] = '5'` pre-set and confirm init throws nothing and the cat defaults to pulse.

- [ ] **Step 4: Commit**

```bash
git add src/cat-lab.mjs build/
git commit -m "feat: cat-lab feeds pulse tempo hint to bytebeat detector"
```

---

### Task 5: Ledger + report to Ray

**Files:**
- Modify: `.superpowers/sdd/2026-12-14-cat-controls/progress.md` (create)

- [ ] **Step 1:** Write the ledger (tasks, commits, audit results, the pulse-always-on CPU note, tunable constants and their values).
- [ ] **Step 2:** Report to Ray for Chrome verification (real audio): long-press toggle, engine select, bytebeat dance speed. No push/merge without his approval.
