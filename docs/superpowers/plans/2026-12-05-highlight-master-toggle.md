# Highlight Master Toggle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A settings master switch (default on) that turns all live code highlighting off, with the four per-mode toggles re-rendered as checkboxes and rewritten descriptions that state exactly what each mode renders.

**Architecture:** `Highlighter` gains a `master` flag; the existing `enabled` getter becomes `master && (any per-mode)`, which already gates `tick()`. `updateCode()` early-returns when master is off, skipping the Lezer parse. UI: one new settings card above the four highlight cards; the four per-mode cards switch from slider markup to checkboxes; master-off disables (greys) the four checkboxes without touching their stored states.

**Tech Stack:** Vanilla ES modules, rollup bundle, Node audit harness pattern (`scripts/audit-radio.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-05-highlight-master-toggle-design.md` — the plan argues from it; executors read both.

## Global Constraints

- Master defaults **on**; persisted under `coderadio.hlMaster` as `'1'/'0'` (same pattern as `coderadio.hlTernary` etc.).
- Master-off preserves the four per-mode states — never write them.
- Descriptions are exact copy from the spec (they document what the user sees; verify wording against `tick()` rendering).
- Lint: tabs, max-len 110, no dangling commas, `arrow-parens: as-needed`, single quotes. Pre-existing repo lint debt out of scope — touched lines clean.
- Commit `src/` + rebuilt `build/` together; bump asset cache-buster in `index.html` when `build/` changes (currently `2026120502` → bump to `2026120503`).

## Review Focus

1. **Master-off must stop ALL rendering, not just new parses** — `tick()` is gated by `enabled` (now includes `master`); a stale `_lastState` must not leak a range when re-enabling. Pinned: Task 1 test (tick returns null with master off, even after a prior successful parse).
2. **Per-mode states survive master off/on** — flipping master off/on must not rewrite `coderadio.hlTernary` etc. Pinned: Task 2 wiring reads sub-states only from sub-checkbox change events; user visual check.
3. **Boot restore ordering** — `coderadio.hlMaster = '0'` at boot must leave the four sub-checkboxes disabled and unchecked-state intact from their own keys. Pinned: Task 2 Step 4 code inspection + user visual check.
4. **Node import safety** — `highlighter.mjs` pulls `@codemirror/lang-javascript`; the audit must import it under Node without a DOM. Pinned: Task 1 (the audit itself is the test).

---

### Task 1: `master` flag on Highlighter + audit

**Files:**
- Modify: `src/highlighter.mjs` (constructor ~line 22, `enabled` getter ~line 30, `updateCode` ~line 37)
- Create: `scripts/audit-highlighter.mjs`

**Interfaces:**
- Consumes: nothing (pure logic + Lezer parse, Node-safe — verified).
- Produces: `highlighter.master` boolean, default `true`; `enabled` getter semantics `master && (ternary || shortCircuit || bitShift || operatorGlow)` — Task 2 wiring reads/writes `highlighter.master` directly.

- [ ] **Step 1: Write the failing test** — create `scripts/audit-highlighter.mjs` modeled on `scripts/audit-radio.mjs` (same tiny pass/fail framework). Import: `const { Highlighter } = await import(<resolve ../src/highlighter.mjs>)`. Tests (sample code `t?t*2:t*3` parses to branches):
  - default state: `new Highlighter()` → `master === true`, `enabled === true`
  - `master = false` → `enabled === false`
  - master off with a per-mode still on → `updateCode('t?t*2:t*3')` returns `false` (parse skipped)
  - master on → `updateCode` returns `true` for the same code
  - `tick(0)` after `updateCode` with master off → `null` (no stale ranges)
  - per-mode independence untouched: with master on, `ternary = false` (others on) → `enabled === true`; all four false → `enabled === false`

- [ ] **Step 2: Run to verify RED**

Run: `node scripts/audit-highlighter.mjs`
Expected: FAIL — `enabled` stays true with `master = false`; `updateCode` doesn't skip.

- [ ] **Step 3: Implement** in `src/highlighter.mjs`: `this.master = true;` in the constructor; `get enabled() { return this.master && (this.ternary || this.shortCircuit || this.bitShift || this.operatorGlow); }`; first line of `updateCode`: `if(!this.master) { this.branches = []; this._vals = []; this._evalFn = null; this._lastState = null; return false; }` (reset stale state so re-enabling can't leak old ranges).

- [ ] **Step 4: Run to verify GREEN**

Run: `node scripts/audit-highlighter.mjs && node scripts/audit-radio.mjs && node scripts/audit-library.mjs && node scripts/audit-legend.mjs`
Expected: highlighter all-pass; radio 37/0; library 7/0; legend 62/0.

- [ ] **Step 5: Lint + commit**

Run: `npx eslint src/highlighter.mjs scripts/audit-highlighter.mjs` — new lines clean (highlighter.mjs has pre-existing debt; only added lines must be clean).

```bash
git add src/highlighter.mjs scripts/audit-highlighter.mjs
git commit -m "Add master flag to highlighter with Node audit"
```

---

### Task 2: Settings UI — master card, checkbox conversion, wiring

**Files:**
- Modify: `index.html` (highlight cards ~lines 108-145)
- Modify: `src/index.mjs` (boot restore ~lines 396-413; wiring ~lines 778-806; modal-open sync ~lines 893-901)
- Modify: `style.css` (near the `.coderadio-setting` rules)
- Rebuild: `build/` via `npm start`; bump cache-buster to `2026120503`

**Interfaces:**
- Consumes: `highlighter.master` (Task 1).

- [ ] **Step 1: Add the master card** — immediately before the Ternary card in `index.html`:

```html
<div class="coderadio-setting">
	<label class="coderadio-switch">
		<input type="checkbox" id="setting-hl-master" checked>
		<span class="coderadio-switch-slider"></span>
	</label>
	<div class="coderadio-setting-text">
		<p class="coderadio-setting-title">Code highlighting</p>
		<p class="coderadio-setting-desc">Master switch for all live code highlighting. Individual modes below keep their settings.</p>
	</div>
</div>
```

- [ ] **Step 2: Convert the four sub-cards to checkboxes + new copy** — replace each card's `<label class="coderadio-switch">…slider…</label>` with `<input type="checkbox" id="setting-hl-…">` (keep the ids: `setting-hl-ternary`, `setting-hl-shortcircuit`, `setting-hl-bitshift`, `setting-hl-opglow`; keep `checked`), styled per the `.coderadio-type-checks` accent (`#2e8b57`). Replace the four descriptions with the exact copy from the spec's Design section.

- [ ] **Step 3: Wire in `src/index.mjs`** — three places:
  - Boot restore (~line 396 block): restore `coderadio.hlMaster` into `highlighter.master` with the same try/catch `'1'/'0'` pattern as the four existing keys.
  - Wiring (~line 778 block): master change listener → `highlighter.master = checked; persist; this._setHlSubEnabled(checked);`. Add a `_setHlSubEnabled(on)` method (near `_setupSettingsModal`) that toggles `.disabled` on the four sub-checkboxes and a `.coderadio-hl-disabled` class on their setting cards. Call it once after boot restore so a persisted `'0'` greys the cards at boot.
  - Modal-open sync (~line 893 block): `hlMaster.checked = highlighter.master` alongside the existing four syncs.

- [ ] **Step 4: Inspect wiring (Review Focus 3)** — `grep -n "hlMaster\|_setHlSubEnabled" src/index.mjs`: boot restore precedes the initial `_setHlSubEnabled` call; sub-checkbox listeners never read or write `coderadio.hlMaster`.

- [ ] **Step 5: CSS in `style.css`** — `.coderadio-hl-disabled` dims the card (`opacity: 0.45`) and blocks pointer events on the checkbox row; matches `.coderadio-setting` structure.

- [ ] **Step 6: Verify + commit**

Run: `npm start` (clean build) && all four audits green && `npx eslint src/index.mjs` — no NEW errors on touched ranges.

```bash
git add index.html src/index.mjs style.css build/
git commit -m "Add code-highlighting master toggle; per-mode toggles as checkboxes"
```

- [ ] **Step 7: User visual check** (human, hard-reload, cache-buster forces fresh JS)

  1. Settings → new "Code highlighting" switch above the four checkboxes; default on
  2. Master off → all highlighting stops immediately; four checkboxes grey out unclickable; their states unchanged
  3. Master on → highlighting returns with exactly the per-mode mix you had
  4. Reload with master off → stays off, cards still greyed
  5. Descriptions match what each mode actually renders (ternary stripes green/blue, && / || glow, gold shift pulse, blue→green→red glow)
