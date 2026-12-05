# Track-Type Filter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Settings-modal checkboxes choose which track types (Bytebeat / Signed Bytebeat / Floatbeat / Funcbeat) the shuffle queue plays; default Bytebeat only.

**Architecture:** New persisted `types` state on `Radio` (DOM-free, own `coderadio.types` storage key), filtered in `_buildShuffleQueue` only — sequential mode and manual selection untouched. Settings modal gains a 4-checkbox section; boot auto-loads the library sections of enabled types so the universe actually contains those tracks.

**Tech Stack:** Vanilla ES modules, rollup bundle, Node audit harness (`scripts/audit-radio.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-05-track-type-filter-design.md` — the plan argues from it; executors read both.

## Global Constraints

- `radio.mjs` stays DOM-free and audit-importable (project convention).
- Types are exactly: `'Bytebeat'`, `'Signed Bytebeat'`, `'Floatbeat'`, `'Funcbeat'`. Untyped tracks are Bytebeat (`track.mode || 'Bytebeat'` upstream).
- Filter applies to the **shuffle queue only**; lock-favorites composes (pool = favorites ∩ enabled types); the currently playing track always finishes.
- All-4-unchecked is NOT a valid state: the last enabled type cannot be unchecked.
- Default: `{ Bytebeat: true, Signed Bytebeat: false, Floatbeat: false, Funcbeat: false }`.
- Lint: tabs, max-len 110, no dangling commas, `arrow-parens: as-needed`, no `no-multi-spaces`. Pre-existing repo lint debt (~612 errors) is OUT of scope — only touched lines must be clean.
- Commit `src/` and rebuilt `build/` together; never hand-edit `build/`. `npm start` rebuilds.

## Review Focus

1. **Uncheck-all guard** — user unchecks the last enabled checkbox → it snaps back on with a brief hint; storage never holds an all-false map. Pinned: Task 1 Test C (core), Task 2 Step 3 (UI revert + hint).
2. **Legacy/partial persisted `coderadio.types`** — JSON missing keys (e.g. pre-feature or new type added later) → missing keys fall back to defaults, no crash. Pinned: Task 1 Test D.
3. **Untyped track metadata** — a universe track with `mode` undefined/absent must play under Bytebeat. Pinned: Task 1 Test E.
4. **Enable-a-type-before-discovery** — user enables Floatbeat having never opened that section; boot auto-load must make floatbeat tracks enter the universe. Pinned: Task 2 Steps 4–6 (code path + user visual check; no DOM harness).
5. **Mid-shuffle type flip** — toggling a type while shuffle is ON rebuilds the queue immediately so the very next pick respects it. Pinned: Task 1 Test B.

---

### Task 1: `types` state in `radio.mjs` + audit tests

**Files:**
- Modify: `src/radio.mjs` (storage constants ~line 35, constructor ~line 53, new methods in the `modes` section ~line 171, `_buildShuffleQueue` ~line 272, persistence ~line 323)
- Modify: `scripts/audit-radio.mjs` (new tests at end; extend `makeTracks` usage per-test, don't touch the shared fixture)

**Interfaces:**
- Consumes: existing `_buildShuffleQueue`, `_emit`, `localStorage` stub in the audit.
- Produces (Task 2 consumes):
  - `radio.types` — `{ 'Bytebeat': bool, 'Signed Bytebeat': bool, 'Floatbeat': bool, 'Funcbeat': bool }`
  - `radio.isTypeEnabled(type)` → bool (unknown type → false)
  - `radio.setTypeEnabled(type, on)` → bool; `true` = applied, `false` = rejected (unknown type, or would disable the last enabled one). Emits `{ type: 'types', trackType, value }` on success.
  - Constant export `TRACK_TYPES` (the 4 names in display order).

- [ ] **Step 1: Write the failing tests** — append to `scripts/audit-radio.mjs`, following the existing `test('…', async r => { … })` pattern. Assertions:

  - **Test A (defaults + filtered queue):** fresh `Radio` has `r.types['Bytebeat'] === true` and the other three `false`. Universe of 3 Bytebeat + 2 Floatbeat + 1 Funcbeat (build a local array inside the test; `mode` set per track); `r.setMode('shuffle', true)`; every entry of `r.shuffledQueue` has mode `'Bytebeat'`; queue length is 3 (unweighted — none rated).
  - **Test B (enable/disable + rebuild while shuffle ON):** same universe; `r.setMode('shuffle', true)`; `r.setTypeEnabled('Floatbeat', true)` returns `true`; queue now contains Floatbeat tracks and no Funcbeat; `r.setTypeEnabled('Floatbeat', false)`; queue is Bytebeat-only again. Also assert a `'types'` event was emitted (collect via `r.subscribe`).
  - **Test C (last-type guard):** with defaults (only Bytebeat on), `r.setTypeEnabled('Bytebeat', false)` returns `false` and `r.types['Bytebeat']` is still `true`. Then enable Floatbeat, disable Bytebeat (succeeds), disable Floatbeat (returns `false`, Floatbeat stays on).
  - **Test D (persistence + legacy partial JSON):** seed `localStorage` with `coderadio.types = '{"Bytebeat":false,"Floatbeat":true}'` (missing two keys) before constructing `Radio` → `types['Bytebeat'] === false`, `types['Floatbeat'] === true`, `types['Signed Bytebeat'] === false` (default), `types['Funcbeat'] === false` (default). After a `setTypeEnabled` call, `localStorage.getItem('coderadio.types')` round-trips all 4 keys.
  - **Test E (untyped track counts as Bytebeat):** universe includes a track with NO `mode` field; with defaults it is in the shuffle queue; disabling Bytebeat removes it.
  - **Test F (sequential unaffected):** with Floatbeat disabled, sequential `next()` still walks the full universe (floatbeat tracks reachable) — filter must not touch `getActiveList`.
  - **Test G (lock-favorites ∩ types):** rate + ⭐ a Floatbeat track; `setMode('lockFavorites', true)`; `setMode('shuffle', true)` → queue excludes the floatbeat favorite (Floatbeat disabled). `setTypeEnabled('Floatbeat', true)` → queue now contains it. Construct the ratings via `r.setRating(key, 'up'); r.toggleFavorite(key)` following the existing tests' API usage.

- [ ] **Step 2: Run to verify RED**

Run: `node scripts/audit-radio.mjs`
Expected: the new tests FAIL (`setTypeEnabled is not a function` / queue length mismatches); existing 30 still pass.

- [ ] **Step 3: Implement in `src/radio.mjs`**

  - `const STORAGE_TYPES = 'coderadio.types';` next to the other storage constants; `export const TRACK_TYPES = ['Bytebeat', 'Signed Bytebeat', 'Floatbeat', 'Funcbeat'];` and a module-level `DEFAULT_TYPES` (Bytebeat true, rest false).
  - Constructor: `this.types = { ...DEFAULT_TYPES };` and call `this._loadTypes();` after `_loadModes()`.
  - `_loadTypes()`: parse `STORAGE_TYPES`; for each name in `TRACK_TYPES`, `this.types[name] = (obj && name in obj) ? !!obj[name] : DEFAULT_TYPES[name]`. Swallow parse errors (keep defaults).
  - `_saveTypes()`: `setItem(STORAGE_TYPES, JSON.stringify(this.types))`, try/catch like `_saveModes`.
  - `isTypeEnabled(type) { return !!this.types[type]; }` — unknown types are absent from the map → false.
  - `setTypeEnabled(type, on)`:
    - `if(!(type in this.types)) return false;`
    - Guard: `if(!on && this.modes /* no */ )` — implement as: if turning off and no OTHER type in `TRACK_TYPES` is enabled, `return false`.
    - Set, `_saveTypes()`, `if(this.modes.shuffle) this._buildShuffleQueue();`, `this._emit({ type: 'types', trackType: type, value: this.types[type] });`, return `true`.
  - `_buildShuffleQueue`: first line becomes `const pool = this.getActiveList().filter(t => this.isTypeEnabled(t.mode || 'Bytebeat'));`

- [ ] **Step 4: Run to verify GREEN**

Run: `node scripts/audit-radio.mjs`
Expected: pass 37, fail 0 (30 existing + 7 new).

- [ ] **Step 5: Lint touched lines**

Run: `npx eslint src/radio.mjs scripts/audit-radio.mjs` and confirm no errors on the added/modified line ranges (pre-existing debt elsewhere is out of scope).

- [ ] **Step 6: Commit**

```bash
git add src/radio.mjs scripts/audit-radio.mjs
git commit -m "Add per-type enable state to radio with shuffle-queue filtering"
```

---

### Task 2: Settings UI, wiring, boot auto-load, bundle rebuild

**Files:**
- Modify: `index.html` (settings modal, after the Continuous Play advance-opts block ~line 177)
- Modify: `src/index.mjs` (`_setupSettingsModal` ~line 694 wiring; checkbox state restore ~line 819 area; boot auto-load ~line 416)
- Rebuild: `build/` via `npm start`

**Interfaces:**
- Consumes: `radio.setTypeEnabled(type, on)` → bool, `radio.types`, `TRACK_TYPES` (Task 1).
- Produces: `#setting-type-bytebeat`, `#setting-type-signed`, `#setting-type-floatbeat`, `#setting-type-funcbeat` checkboxes; `#coderadio-type-hint` transient hint element.

- [ ] **Step 1: Add the modal section in `index.html`** — after the `#coderadio-advance-opts` div (line ~177), four `.coderadio-setting` rows in the existing switch pattern. IDs in order: `setting-type-bytebeat` (title "Bytebeat", desc "Classic 8-bit unsigned tracks — the default radio type.", `checked`), `setting-type-signed` ("Signed Bytebeat", "Signed 8-bit tracks (silence at 0). Mostly in the Classic section."), `setting-type-floatbeat` ("Floatbeat", "Float-output tracks — smoother, higher-fidelity sound."), `setting-type-funcbeat` ("Funcbeat", "Function tracks — code as a function of t, richest expressiveness."). Give the first row's title `Track types: Bytebeat` and the others plain names; add one shared hint element after the four rows:

```html
<p id="coderadio-type-hint" class="coderadio-num-desc is-hidden">At least one type must stay enabled.</p>
```

- [ ] **Step 2: Wire the checkboxes in `src/index.mjs` `_setupSettingsModal`** (after the existing checkbox wiring, ~line 758). Map id → type name: `setting-type-bytebeat` → `'Bytebeat'`, `setting-type-signed` → `'Signed Bytebeat'`, `setting-type-floatbeat` → `'Floatbeat'`, `setting-type-funcbeat` → `'Funcbeat'`. On `change`: `const ok = radio.setTypeEnabled(type, box.checked); if(!ok) { box.checked = radio.isTypeEnabled(type); show hint for ~2.5s (remove `is-hidden`, setTimeout to re-add) }`. Set each checkbox's initial `checked` from `radio.isTypeEnabled(type)` at wiring time (covers boot-with-persisted-state).

- [ ] **Step 3: Boot auto-load for enabled types** — in the boot IIFE after the Classic auto-load block (`src/index.mjs` ~line 424, before `restoreLastTrack()`): for each enabled type with a section, await-load its library header the same way Classic does (`library.onclickLibraryHeader(summary)` on the `.library-header` previousElementSibling of the container). Mapping: `Floatbeat` → `#library-floatbeat` then `#library-floatbeat-big`; `Funcbeat` → `#library-funcbeat`; `Signed Bytebeat` → none (lives in Classic). Wrap each in try/catch like the Classic block. Note the containers may not exist in all layouts — null-check.

- [ ] **Step 4: Verify build + lint + audit**

Run: `npm start` (bundle builds clean) && `node scripts/audit-radio.mjs` (37/0) && `npx eslint src/index.mjs` — no NEW errors on touched line ranges.

- [ ] **Step 5: Commit**

```bash
git add index.html src/index.mjs build/
git commit -m "Add track-type checkboxes to settings with boot auto-load of enabled sections"
```

- [ ] **Step 6: User visual check** (human, at the local preview server)

  1. ⚙️ modal shows the four type switches, Bytebeat on by default
  2. Unchecking Bytebeat alone → snaps back on + hint appears
  3. Enabling Floatbeat (after a reload so auto-load runs) → shuffle starts playing floatbeat tracks
  4. With Floatbeat enabled + ⭐🔒 on a floatbeat favorite → favorites shuffle includes it; disabling Floatbeat excludes it
