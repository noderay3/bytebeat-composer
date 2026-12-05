# Curate Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a "Curate mode" toolbar toggle that disables the 3× 👍 shuffle weighting so every track plays evenly.

**Architecture:** A third field `curate` in `Radio.modes` (same pattern as `shuffle`/`lockFavorites`): button → `toggleMode('curate')` → queue rebuild → localStorage persistence → `_syncRadioToolbar` mirror. Default OFF = today's weighted behavior.

**Tech Stack:** Vanilla ES modules, rollup bundle, Node audit scripts (no test framework — `scripts/audit-radio.mjs` is the harness).

**Spec:** `docs/superpowers/specs/2026-12-04-curate-mode-design.md`

## Global Constraints

- Tabs for indentation; ESLint enforces `max-len` 110, no single-line dangling commas, `arrow-parens: as-needed`. Run `npx eslint .` before committing.
- Commit `src/` and rebuilt `build/` together; never hand-edit `build/` (`npm start` = rollup).
- Keep DOM-free logic in `src/radio.mjs` — audits import it directly under Node.
- `src/index.mjs` is frozen by the lab-first rule except for this feature's minimal wiring (user-approved override).
- Existing audit total is 27 passing; it must stay green after every task.

## Review Focus

- Curate ON + lock-favorites ON together → uniform among favorites only. Pinned: Task 1, Test A phase 2.
- Legacy persisted `coderadio.modes` JSON without `curate` → loads as weighted (curate false), no crash. Pinned: Task 1, Test C.
- Curate flipped while shuffle is OFF, then shuffle enabled → flat queue. Pinned: Task 1, Test B final assertion.
- Boot with persisted curate=true → button renders active with ON tooltip. Pinned: Task 2 verification (user visual check — headless has no DOM harness here).
- Tooltip must read differently in each state (ON: even shuffle; OFF: 👍 3×). Pinned: Task 2 verification, both states.

---

### Task 1: `curate` mode in radio.mjs (logic + persistence)

**Files:**
- Modify: `src/radio.mjs` (modes init ~line 52, spec comment ~line 23, `needsRebuild` ~line 180, weight ~line 274, `_loadModes` ~line 325)
- Test: `scripts/audit-radio.mjs` (add after the existing shuffle-weight test, ~line 239)

**Interfaces:**
- Consumes: existing `setMode`/`toggleMode`/`_buildShuffleQueue`/`_loadModes` (no signature changes).
- Produces: `radio.modes.curate` (boolean, default `false`); `setMode('curate', v)` rebuilds the shuffle queue when shuffle is ON; persisted inside the `coderadio.modes` JSON. Task 2 calls `radio.toggleMode('curate')` and reads `radio.modes.curate`.

- [ ] **Step 1: Write the failing tests** — append after the `shuffle weight` test in `scripts/audit-radio.mjs`:

```js
test('curate mode: 👍 plays 1× — even shuffle', async (r, t) => {
	r.setRating(t[0], 'up');
	r.setMode('curate', true);
	r.setMode('shuffle', true);
	eq(r.shuffledQueue.length, t.length, 'queue is flat — no 3× duplication');
	const counts = new Map(t.map(x => [x.hash, 0]));
	for(let i = 0; i < r.shuffledQueue.length; i++) {
		const h = r.next().hash;
		counts.set(h, counts.get(h) + 1);
	}
	for(const x of t) eq(counts.get(x.hash), 1, `${ x.hash } plays exactly once`);
	// phase 2: curate + lock-favorites → uniform among favorites only
	r.toggleFavorite(t[1]);
	r.toggleFavorite(t[3]);
	r.setMode('lockFavorites', true);
	eq(r.shuffledQueue.length, 2, 'favorites-only pool stays flat');
});

test('toggling curate rebuilds the running shuffle queue', async (r, t) => {
	r.setRating(t[0], 'up');
	r.setMode('shuffle', true);
	eq(r.shuffledQueue.length, t.length + 2, 'weighted queue: 👍 duplicated 3×');
	r.setMode('curate', true);
	eq(r.shuffledQueue.length, t.length, 'curate ON rebuilds flat');
	r.setMode('curate', false);
	eq(r.shuffledQueue.length, t.length + 2, 'curate OFF restores weighting');
	r.setMode('shuffle', false);
	r.setMode('curate', true);
	r.setMode('shuffle', true);
	eq(r.shuffledQueue.length, t.length, 'flat after re-enable following an OFF-state flip');
});

test('curate persists; legacy modes JSON loads weighted', async (r) => {
	r.setMode('curate', true);
	const r2 = new Radio();
	eq(r2.modes.curate, true, 'curate survives a reload');
	storage.set('coderadio.modes', JSON.stringify({ shuffle: true, lockFavorites: false }));
	const r3 = new Radio();
	eq(r3.modes.curate, false, 'legacy JSON without curate → weighted default');
	eq(r3.modes.shuffle, true);
});
```

- [ ] **Step 2: Run the audit to verify the new tests fail**

Run: `node scripts/audit-radio.mjs`
Expected: the 3 new tests FAIL (curate is undefined → `r.modes.curate` undefined; weighted queue length 8 ≠ 6); the existing 27 still pass.

- [ ] **Step 3: Implement in `src/radio.mjs`**

1. Spec comment block (~line 23), after the 👍 weighting line add:
   `- 🧑‍🍳 curate mode: when ON, the 👍 3× weighting is disabled (even shuffle).`
2. Constructor (~line 52): `this.modes = { shuffle: false, lockFavorites: false, curate: false };`
3. `needsRebuild` (~line 180) — add a third clause:
   `|| (field === 'curate' && this.modes.shuffle && before.curate !== this.modes.curate)`
4. Weight in `_buildShuffleQueue` (~line 274):
   `const w = (!this.modes.curate && this.getRating(trackKey(t)).rating === 'up') ? SHUFFLE_WEIGHT_UP : 1;`
5. `_loadModes` (~line 325): add `curate: !!obj.curate,` to the defensive object. (`_saveModes` serializes `this.modes` wholesale — no change.)

- [ ] **Step 4: Run the audit to verify everything passes**

Run: `node scripts/audit-radio.mjs && npx eslint src/radio.mjs scripts/audit-radio.mjs`
Expected: `pass: 30  fail: 0`, lint clean.

- [ ] **Step 5: Commit**

```bash
git add src/radio.mjs scripts/audit-radio.mjs
git commit -m "Add curate mode to radio: toggle disables 3x thumbs-up shuffle weighting"
```

### Task 2: Toolbar button + wiring + bundle rebuild

**Files:**
- Modify: `index.html` (toolbar ~line 317, help rows ~line 48)
- Modify: `src/index.mjs` (click dispatch ~line 198, `_syncRadioToolbar` ~line 530)
- Rebuild: `build/` via `npm start`

**Interfaces:**
- Consumes: `radio.toggleMode('curate')`, `radio.modes.curate` (Task 1).
- Produces: `#control-curate` button (🧑‍🍳) with state-driven `.is-active` class and tooltip.

- [ ] **Step 1: Add the button in `index.html`** — between `#control-shuffle` and `#control-lock-fav` (~line 317):

```html
<button id="control-curate" class="control-button" title="Curate mode — 👍 tracks play 3×">🧑‍🍳</button>
```

- [ ] **Step 2: Add the help row in `index.html`** — between the 🔀 and ⭐🔒 rows (~line 48):

```html
<dt><span class="coderadio-help-icon">🧑‍🍳</span></dt><dd>Curate mode — even shuffle (👍 weighting off)</dd>
```

- [ ] **Step 3: Wire the click in `src/index.mjs`** — after the `control-lock-fav` case (~line 201):

```js
case 'control-curate':
	radio.toggleMode('curate');
	this._syncRadioToolbar();
	break;
```

- [ ] **Step 4: Mirror state in `_syncRadioToolbar`** (`src/index.mjs` ~line 531, after the lock-fav `apply`):

```js
apply('control-curate', radio.modes.curate);
const curateBtn = document.getElementById('control-curate');
if(curateBtn) {
	curateBtn.title = radio.modes.curate
		? 'Curate mode — even shuffle'
		: 'Curate mode — 👍 tracks play 3×';
}
```

- [ ] **Step 5: Verify build + lint**

Run: `npm start && npx eslint .`
Expected: rollup emits `build/index.js` cleanly; lint clean.

- [ ] **Step 6: Commit (src + index.html + build together)**

```bash
git add src/index.mjs index.html build/
git commit -m "Add curate-mode toolbar button with state tooltip and help entry"
```

- [ ] **Step 7: User visual check** (server already running on :9876 — reload the page)

Ask the user to confirm: 🧑‍🍳 button appears between 🔀 and ⭐🔒; clicking toggles its highlight; tooltip reads "Curate mode — even shuffle" when ON and "Curate mode — 👍 tracks play 3×" when OFF; with a 👍'd track, ON makes shuffle even.
