# Radio Mode Settings + Analysis-Informed Playback — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Continuous Play auto-advance with a Radio Mode settings section driven by the Phase 1 track analysis, and show real track lengths (or ∞) in the library and player.

**Architecture:** A generated data module (`src/analysis-data.mjs`, built from `analysis-results.json` by a script) feeds three consumers: a new pure advance/trim math module, the radio shuffle-pool filter, and the duration badges. The settings modal's Continuous Play section is replaced by Radio Mode; `src/index.mjs` wires settings → timers.

**Tech Stack:** Vanilla ES modules, rollup bundle (committed `build/`), Node audit scripts.

**Spec:** `docs/superpowers/specs/2026-12-11-radio-mode-settings-design.md`

## Global Constraints

- Tabs for indentation; ESLint: `max-len` 110, no dangling commas, `arrow-parens: as-needed`. Run `npx eslint <files>` before every commit.
- Audits must pass before each commit: `node scripts/audit-radio.mjs`, `node scripts/audit-analysis.mjs`, `node scripts/audit-track-card.mjs`.
- `build/` is committed and shipped as-is; run `npm start` and commit `src/` + rebuilt `build/` together. Never hand-edit `build/`.
- Do not modify `src/loop-samples.mjs`, `src/track-list.mjs` badge *data source* is the only change there (lab-freeze applies to the file's logic, consumers switch to the new module).
- Commit after each task with a descriptive message. Work in `bytebeat-radio-fyn` (`analysis/fyn`); merge to `main` and push at the end (Ray authorized).
- DOM-free logic stays in plain `.mjs` modules importable by Node audits.

## Review Focus

1. **Track with no analysis entry** (unknown hash): badge shows ∞, advance uses the infinite limit, nothing throws. → Task 2 test `unknown track treated as infinite`.
2. **Skip-infinite ON + lock-favorites ON**: lock-favorites wins — favorites play even if infinite (lock-favorites bypasses the pool). → Task 3 test `lockFavorites bypasses skipInfinite`.
3. **skipInfinite would empty the pool**: rejected like the last-enabled-type guard, returns false, setting unchanged. → Task 3 test `skipInfinite rejected when pool would empty`.
4. **Loop longer than the cap**: plays exactly once, then advances (not zero, not N loops). → Task 2 test `loop over cap plays once`.
5. **Trim data edge**: `silenceGapSamples ≥ periodSamples` (corrupt/odd data) — clamped so effective end stays > 0. → Task 2 test `trim clamped to positive end`.

---

### Task 1: Analysis data module + generator

**Files:**
- Create: `scripts/make-analysis-data.mjs`
- Create (generated): `src/analysis-data.mjs`
- Test: `scripts/audit-radio.mjs` (new section)

**Interfaces:**
- Produces: `export const ANALYSIS_DATA` — plain object keyed by `track.hash || track.code`, values `{ k, p, e, s }` where `k` ∈ `'loop'|'cutoff'|'pi'`, `p` = periodSamples (loop), `e` = endSample (cutoff), `s` = silenceGapSamples (0 if none).
- Produces: `export function getAnalysis(track)` → normalized `{ kind, periodSamples, endSample, silenceGapSamples }` or `null` when the track is missing/argument is null. Normalizes `k` → kind, fills absent numbers with `null`.

- [ ] **Step 1: Write the failing audit tests** (in `scripts/audit-radio.mjs`, new "analysis data" section):

```js
const { ANALYSIS_DATA, getAnalysis } = await import('../src/analysis-data.mjs');
check('analysis data covers the full corpus', () => {
	ok(Object.keys(ANALYSIS_DATA).length > 1800, `only ${ Object.keys(ANALYSIS_DATA).length } entries`);
});
check('every entry has a valid kind', () => {
	for(const v of Object.values(ANALYSIS_DATA)) {
		ok(['loop', 'cutoff', 'pi'].includes(v.k), `bad kind ${ v.k }`);
	}
});
check('loop entries carry periodSamples, cutoff entries carry endSample', () => {
	for(const v of Object.values(ANALYSIS_DATA)) {
		if(v.k === 'loop') ok(v.p > 0, 'loop without period');
		if(v.k === 'cutoff') ok(v.e > 0, 'cutoff without endSample');
	}
});
check('getAnalysis normalizes and returns null for unknown tracks', () => {
	const known = getAnalysis({ hash: Object.keys(ANALYSIS_DATA)[0] });
	ok(known && ['loop', 'cutoff', 'pi'].includes(known.kind), 'no normalized kind');
	eq(getAnalysis({ hash: 'nope' }), null, 'unknown hash should be null');
	eq(getAnalysis(null), null, 'null track should be null');
});
```

- [ ] **Step 2: Run** `node scripts/audit-radio.mjs` — expect FAIL (module does not exist).
- [ ] **Step 3: Write `scripts/make-analysis-data.mjs`** — reads `analysis-results.json`, emits `src/analysis-data.mjs` with a header comment (source, generated-at, counts per kind) and `export const ANALYSIS_DATA = {...}` plus the hand-written `getAnalysis` normalizer (the generator writes the data literal only; the normalizer is a static template string in the generator). Key: `t.track.hash || t.track.code`. Run it.
- [ ] **Step 4: Run** `node scripts/audit-radio.mjs` — expect PASS. `npx eslint src/analysis-data.mjs scripts/make-analysis-data.mjs`.
- [ ] **Step 5: Commit** `feat: generated analysis-data module from phase-1 results`.

### Task 2: Pure advance/trim math — `src/radio-advance.mjs`

**Files:**
- Create: `src/radio-advance.mjs`
- Test: `scripts/audit-radio.mjs` (new section)

**Interfaces:**
- Consumes: `getAnalysis` from Task 1.
- Produces:
  - `formatDuration(samples, sr)` → `'X.Xs'` when `< 10 s`, else `'m:ss'` (e.g. `0.5s`, `2:45`).
  - `badgeFor(info, sr)` → `{ text, title, evolving }`; `evolving` true when `info` is null or kind `'pi'` (text `'∞'`); loop → `formatDuration(periodSamples, sr)`; cutoff → `formatDuration(endSample, sr)`; title mentions `verified loop` / `ends (silence after)` / `no repeat within analysis window`, and appends `· Ns silence tail` when `silenceGapSamples > 0`.
  - `effectiveEndSamples(info, settings, sr)` → samples where audible playback should stop, or `null`: loop+silence → `period − silenceGap + skipSilenceSec·sr` (clamped > 0); cutoff → `endSample + skipSilenceSec·sr`; otherwise `null`.
  - `computePlayMs(info, settings, sr)` → auto-advance duration in ms: loop → `min(loopsBeforeAdvance, 1 if period ≥ maxLoopSec) × effective period` where effective period = trimmed end when trimming applies, else periodSamples; cutoff → `effectiveEndSamples / sr × 1000`; pi/unknown → `infiniteLimitSec × 1000`.
  - Settings shape (consumed read-only): `{ loopsBeforeAdvance: number, trimSilence: boolean, skipSilenceSec: number, maxLoopSec: number, infiniteLimitSec: number }`.

- [ ] **Step 1: Write failing tests** — one per Review Focus item plus the happy paths:

```js
check('formatDuration: sub-10s and long forms', () => {
	eq(formatDuration(4000, 8000), '0.5s');
	eq(formatDuration(8000 * 165, 8000), '2:45');
});
check('badgeFor: loop, cutoff, pi, unknown, silence tail', () => {
	eq(badgeFor({ kind: 'loop', periodSamples: 8000 * 12, silenceGapSamples: 0 }, 8000).text, '0:12');
	eq(badgeFor({ kind: 'cutoff', endSample: 8000 * 201 }, 8000).text, '3:21');
	eq(badgeFor(null, 8000).text, '∞');
	ok(badgeFor({ kind: 'loop', periodSamples: 8000, silenceGapSamples: 8000 * 18 }, 8000).title.includes('18s silence'));
});
check('unknown track treated as infinite', () => {
	eq(computePlayMs(null, SETTINGS, 8000), SETTINGS.infiniteLimitSec * 1000);
});
check('loop over cap plays once', () => {
	const info = { kind: 'loop', periodSamples: 8000 * 200, silenceGapSamples: 0 };
	eq(computePlayMs(info, { ...SETTINGS, maxLoopSec: 120 }, 8000), 200 * 1000);
});
check('loops before advancing multiplies trimmed period', () => {
	const info = { kind: 'loop', periodSamples: 8000 * 10, silenceGapSamples: 8000 * 2 };
	// trim on, skip 1s: effective period = (10 - 2 + 1) = 9s; 3 loops = 27s
	eq(computePlayMs(info, { ...SETTINGS, trimSilence: true, skipSilenceSec: 1 }, 8000), 27000);
});
check('cutoff plays to end + skip', () => {
	const info = { kind: 'cutoff', endSample: 8000 * 30 };
	eq(computePlayMs(info, { ...SETTINGS, skipSilenceSec: 1 }, 8000), 31000);
});
check('trim clamped to positive end', () => {
	const info = { kind: 'loop', periodSamples: 8000, silenceGapSamples: 8000 };
	ok(effectiveEndSamples(info, { skipSilenceSec: 1 }, 8000) > 0);
});
```

(`SETTINGS` = the defaults from the spec: loops 3, trim on, skip 1, maxLoop 120, infiniteLimit 3600 — define once at the top of the section.)

- [ ] **Step 2: Run** `node scripts/audit-radio.mjs` — expect FAIL.
- [ ] **Step 3: Implement** the four functions. `computePlayMs` uses `effectiveEndSamples` for the trimmed period; the cap check compares the *untrimmed* loop seconds against `maxLoopSec`.
- [ ] **Step 4: Run** — PASS. ESLint clean.
- [ ] **Step 5: Commit** `feat: pure radio advance/trim math on analysis data`.

### Task 3: `skipInfinite` in the radio pool — `src/radio.mjs`

**Files:**
- Modify: `src/radio.mjs` (state, persistence, `_buildShuffleQueue`)
- Test: `scripts/audit-radio.mjs`

**Interfaces:**
- Consumes: `getAnalysis` from Task 1 (direct import — pure data module).
- Produces: `radio.skipInfinite` (bool, default false), `setSkipInfinite(on)` → `false` when it would empty the shuffle pool (mirror `setTypeEnabled`'s guard), else persists to `coderadio.skipInfinite`, rebuilds the queue, emits `{ type: 'skipInfinite', value }`.

- [ ] **Step 1: Write failing tests** — `radio.mjs` imports `getAnalysis` statically, so tests must use **real hashes** from `ANALYSIS_DATA` (query the map at test time for one `'loop'`-kind and one `'pi'`-kind key; do not mock):

```js
check('skipInfinite filters pi/unknown from the shuffle queue', () => {
	const loopHash = Object.keys(ANALYSIS_DATA).find(k => ANALYSIS_DATA[k].k === 'loop');
	const piHash = Object.keys(ANALYSIS_DATA).find(k => ANALYSIS_DATA[k].k === 'pi');
	const r = new Radio();
	r.setUniverseProvider(() => [{ hash: loopHash, mode: 'Bytebeat' }, { hash: piHash, mode: 'Bytebeat' }]);
	r.setMode('shuffle', true);
	r.setSkipInfinite(true);
	const keys = r.shuffledQueue.map(t => t.hash);
	ok(!keys.includes(piHash), 'pi track leaked into shuffle queue');
	ok(keys.includes(loopHash), 'loop track missing from queue');
});
check('lockFavorites bypasses skipInfinite', () => {
	const piHash = Object.keys(ANALYSIS_DATA).find(k => ANALYSIS_DATA[k].k === 'pi');
	const r = new Radio();
	r.setUniverseProvider(() => [{ hash: piHash, mode: 'Bytebeat' }]);
	r.toggleFavorite({ hash: piHash });
	r.setMode('lockFavorites', true);
	r.setSkipInfinite(true);
	ok(r.shuffledQueue.some(t => t.hash === piHash), 'favorite pi track dropped despite lock');
});
check('skipInfinite rejected when pool would empty', () => {
	const piHash = Object.keys(ANALYSIS_DATA).find(k => ANALYSIS_DATA[k].k === 'pi');
	const r = new Radio();
	r.setUniverseProvider(() => [{ hash: piHash, mode: 'Bytebeat' }]);
	r.setMode('shuffle', true);
	eq(r.setSkipInfinite(true), false, 'should reject');
	eq(r.skipInfinite, false, 'state must not change');
});
```

- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** — filter in `_buildShuffleQueue` next to the type filter (sequential next/prev stay analysis-agnostic, same precedent as types): `!(radio.skipInfinite && (!info || info.kind === 'pi'))`. Guard: applying skip-infinite when the filtered pool is empty returns false without changing state.
- [ ] **Step 4: Run** — PASS. ESLint clean.
- [ ] **Step 5: Commit** `feat: skip-infinite shuffle pool filter`.

### Task 4: Radio Mode settings section — `index.html` + `src/index.mjs`

**Files:**
- Modify: `index.html` (settings modal: replace Continuous Play block, lines ~163–183)
- Modify: `src/index.mjs` (settings load ~432–447, modal wiring ~786–800, advance timer ~1036–1070)

**Interfaces:**
- Consumes: `computePlayMs`, `getAnalysis` from Tasks 1–2; `radio.setSkipInfinite` from Task 3.
- Produces: `this.radioSettings = { autoAdvance, loopsBeforeAdvance, trimSilence, skipSilenceSec, skipInfinite, maxLoopSec, infiniteLimitSec }` on the player object; localStorage keys `coderadio.autoAdvance`, `coderadio.loopsBeforeAdvance`, `coderadio.trimSilence`, `coderadio.skipSilenceSec`, `coderadio.skipInfinite`, `coderadio.maxLoopSec`, `coderadio.infiniteLimitSec`. Migration: absent `coderadio.autoAdvance` + old `coderadio.continuousPlay === '1'` → `autoAdvance: true`.

- [ ] **Step 1: HTML** — replace the Continuous Play setting + `coderadio-advance-opts` block with a "Radio Mode" section: auto-advance toggle (`setting-auto-advance`), then an options container (`coderadio-radio-opts`, hidden when off) holding: Loops before advancing (`setting-loops-before-advance`, min 1 max 100), Loop cap (`setting-max-loop-sec`, min 10 max 3600 step 10, desc "a single loop longer than this plays once, then advances"), Trim silence at loop end (`setting-trim-silence`), Skip into silence (`setting-skip-silence-sec`, min 0 max 30 step 0.5), Skip infinite tracks (`setting-skip-infinite`), Time limit on infinite tracks (`setting-infinite-limit-sec`, min 30 max 86400 step 60). Match existing `coderadio-setting` / `coderadio-num-row` markup exactly.
- [ ] **Step 2: index.mjs load** — replace `loadAdvanceSettings` with `loadRadioSettings` per the Interfaces block (keep `this._advanceTimer = null`). Remove `continuousPlay`/`minPlaySec`/`evolvingMaxSec` reads; keep `maxLoopSec` under its existing key.
- [ ] **Step 3: index.mjs wiring** — in `_setupSettingsModal`, replace the Continuous Play block: each input binds `change` → update `this.radioSettings.<field>` + persist + restart the advance timer if playing. `setting-skip-infinite` calls `radio.setSkipInfinite(checked)` and reverts the checkbox when it returns false (show `coderadio-type-hint`-style rejection: reuse a small hint element `coderadio-skip-hint`).
- [ ] **Step 4: Advance timer** — rewrite `_computePlayDuration` to `computePlayMs(getAnalysis(radio.currentTrack), this.radioSettings, sr)`; `_startAdvanceTimer`/`_clearAdvanceTimer` unchanged otherwise. Delete the old `_computePlayDuration` body and the `LOOP_SAMPLES` import if it becomes unused in `index.mjs` (check `track-list.mjs` still imports it until Task 5).
- [ ] **Step 5: Verify** — `npm start`, reload `http://localhost:8765`, open settings: Radio Mode section renders, toggle shows/hides options, values persist across reload. Manual check (Ray or browser tab): play a LOOP track, confirm advance after 3 loops.
- [ ] **Step 6: Run all audits + eslint on touched files. Commit** `feat: radio mode settings section replaces continuous play`.

### Task 5: Library badge from real data — `src/track-list.mjs`

**Files:**
- Modify: `src/track-list.mjs:230-247` (duration badge)
- Test: covered by `badgeFor` tests in Task 2; DOM wiring verified in Task 7 browser check.

**Interfaces:**
- Consumes: `getAnalysis`, `badgeFor` from Tasks 1–2.
- Produces: badge cell behavior — replaces the `LOOP_SAMPLES[hash]` lookup with `badgeFor(getAnalysis(track), sr)`; `evolving` → existing `coderadio-duration-evolving` class + `'∞'`; else text + tooltip from `badgeFor`.

- [ ] **Step 1: Swap the lookup** — keep the existing badge element/CSS classes; text/title/class come from `badgeFor`. Remove the `LOOP_SAMPLES` import from `track-list.mjs`.
- [ ] **Step 2: Verify** — `npm start`, reload, expand a library section: loop tracks show loop length, CUTOFF tracks show audible length, others ∞. Spot-check the HydrideX track (was ERROR, now PI → ∞) and a known LOOP (e.g. hash of `t*(t>>9|t>>13)&255` family).
- [ ] **Step 3: Audits + eslint. Commit** `feat: library duration badges from phase-1 analysis`.

### Task 6: Player counter `m:ss / total`

**Files:**
- Modify: `index.html` (counter group, line ~263: add `<span id="control-counter-total">` after the counter input)
- Modify: `src/index.mjs` (`setCounterUnits` ~1628, `setCounterValue` ~1632, units toggle ~1830, settings load)

**Interfaces:**
- Consumes: `formatDuration`, `effectiveEndSamples`, `getAnalysis` from Tasks 1–2.
- Produces: `settings.counterUnits` ∈ `'t' | 'sec' | 'min'` (migrates `isSeconds`: false → `'t'`, true → `'sec'`); the units button cycles t → sec → min and its label shows the current unit; `#control-counter-total` shows `/ m:ss` (or `/ ∞`) where total = `effectiveEndSamples` trimmed end for loop+silence and cutoff, `periodSamples` for plain loop, ∞ otherwise; updates in `setCounterValue` (tick path) and on track load.

- [ ] **Step 1: HTML** — add the span after `#control-counter` with a muted style (reuse `control-text` class + a new `control-counter-total` class for dimming in `style.css`).
- [ ] **Step 2: Units cycle** — replace `isSeconds` bool with `counterUnits`; `toggleCounterUnits` cycles the three; `setCounterUnits` renders the counter per unit (`t` raw samples, `sec` seconds, `min` m:ss via `formatDuration`). Migrate persisted `isSeconds`.
- [ ] **Step 3: Total span** — in `setCounterValue` (or a small `_updateCounterTotal` called from it and from track load), set the span text from `getAnalysis(radio.currentTrack)`; cache the total per track, recompute only when the track changes.
- [ ] **Step 4: Verify** — reload, play a loop track: counter shows `m:ss / 0:12` in min mode, total appears immediately on track load, ∞ for PI tracks. Manual check.
- [ ] **Step 5: Audits + eslint. Commit** `feat: player counter m:ss units + track total readout`.

### Task 7: Bundle, full verification, ship

**Files:**
- Modify: `build/` (rebuilt), `.superpowers/sdd/PLAN/progress.md`

- [ ] **Step 1:** `npm start` (rebuild all bundles including `build/index.js`).
- [ ] **Step 2:** Run the full gate: `node scripts/audit-radio.mjs && node scripts/audit-analysis.mjs && node scripts/audit-track-card.mjs && npx eslint .` — record results (eslint full-repo has pre-existing debt; only new violations block).
- [ ] **Step 3:** Browser-verify on `http://localhost:8765`: settings section, badges, counter total, auto-advance on a short loop track, skip-infinite toggle rejection when pool would empty (lock favorites to one infinite track, enable skip-infinite, expect revert).
- [ ] **Step 4:** Bump `?version=` cache-bust in `index.html` to today's date.
- [ ] **Step 5:** Commit `chore: rebuild bundle for radio mode settings`, update progress ledger, ff-merge `analysis/fyn` → `main` in `~/opencode/bytebeat-radio`, push. Verify live: `build/index.js` contains the new settings ids; `analysis.html` still loads.
