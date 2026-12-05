# Floating Library Buttons Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the reference panel's 22px collapsed strip (covers the library scrollbar) with a floating 3-button stack at the bottom-right — reference toggle, scroll-to-top, collapse-all — and make the collapsed panel fully hidden.

**Architecture:** A fixed-position `#library-fabs` stack dispatches through the existing `handleEvent` click switch (`#content` scope — the legend panel is outside it, so its chevron keeps its own handler in `legend.mjs`). The panel's collapsed state switches from `width: 22px` to `translateX(100%)` + `visibility: hidden`.

**Tech Stack:** Vanilla ES modules, rollup bundle, existing audit suite as regression gate.

**Spec:** `docs/superpowers/specs/2026-12-05-floating-library-buttons-design.md` — the plan argues from it; executors read both.

## Global Constraints

- No keyboard shortcuts; no persistence of stack position; legend content and `scripts/audit-legend.mjs` untouched.
- Collapse-all targets outer `.library-content` details only — NOT nested `songs-toggle` details (radio.Next relies on those being open).
- Icons: inline SVGs matching the chevron aesthetic (stroke currentColor, round caps).
- Buttons hidden in compact mode (`body.compact-mode`).
- Lint: tabs, max-len 110, no dangling commas, `arrow-parens: as-needed`. Pre-existing debt out of scope; touched lines clean.
- Commit `src/` + rebuilt `build/` together; bump the asset cache-buster in `index.html` whenever `build/` changes (standing ruling — currently `2026120501`, bump to `2026120502`).

## Review Focus

1. **Dead-code trap:** the dispatch's `'legend-handle'` case is dead (`#legend-panel` is outside `#content`/`main`, so panel clicks never reach `handleEvent`) — removing it must not break the chevron, which is handled by `legend._onClick` on the panel. Pinned: Task 1 Step 5 user visual check (chevron still collapses).
2. **Double-toggle risk:** if a click on a FAB ever reached both the dispatch and another handler, `legend.toggle()` would fire twice (open→close no-op). FABs live inside `#content`, dispatch only — verify no other listener targets them. Pinned: Task 1 Step 4 code inspection.
3. **Collapse-all scope:** must not close nested per-author `songs-toggle` details (radio.Next force-opens them at render, but needlessly fighting it is wrong). Pinned: Task 1 selector `details.library-content[open]`.
4. **Scrollbar clearance:** the stack's right offset must clear the library scrollbar (`#container-scroll` scrolls; scrollbar sits at the viewport edge). Pinned: Task 1 CSS `right: 28px` + user visual check.
5. **Resizer regression:** panel width drag + persisted width must still work after the transition property changes from `width` to `transform`. Pinned: Task 2 Step 3 user visual check.

---

### Task 1: Floating button stack + toolbar ref-button removal

**Files:**
- Modify: `index.html` (add `#library-fabs` before `#legend-panel` ~line 561; remove `#control-legend` button ~line 324)
- Modify: `src/index.mjs` (dispatch: add 3 FAB cases ~line 185; remove `'control-legend'`/`'legend-handle'` cases)
- Modify: `style.css` (new `.library-fabs` block near the legend styles ~line 1956)
- Rebuild: `build/` via `npm start`; bump cache-buster to `2026120502`

**Interfaces:**
- Consumes: `legend.toggle()` (existing instance in `index.mjs` scope).
- Produces: `#fab-reference`, `#fab-scroll-top`, `#fab-collapse-all` button ids (Task 2 doesn't consume them, but the dispatch cases live beside the legend case being removed).

- [ ] **Step 1: Add the stack in `index.html`** — **AMENDED (review fix):** place it
      *inside* `<main id="content">`, immediately before `</main>` — the original
      instruction (before `<aside id="legend-panel">`) puts the div outside the
      delegated click listener's scope (`ui.mainElem`), leaving all three FABs
      dead. `#content` has no transform/filter/contain, so `position: fixed`
      stays viewport-relative. Add `role="group"` to the container div:

```html
	<div id="library-fabs" aria-label="Library shortcuts">
		<button id="fab-reference" class="library-fab" title="Bytebeat reference" aria-label="Toggle bytebeat reference panel">
			<svg viewBox="0 0 16 16" aria-hidden="true">
				<path d="M4 1.5h5.5L13 5v9.5H4z" />
				<path d="M9.5 1.5V5H13" />
				<path d="M6 8h4M6 10.5h4" />
			</svg>
		</button>
		<button id="fab-scroll-top" class="library-fab" title="Scroll to top" aria-label="Scroll library to top">
			<svg viewBox="0 0 16 16" aria-hidden="true">
				<path d="M3 10l5-5 5 5" />
			</svg>
		</button>
		<button id="fab-collapse-all" class="library-fab" title="Collapse all sections" aria-label="Collapse all library sections">
			<svg viewBox="0 0 16 16" aria-hidden="true">
				<path d="M3 8.5l5-5 5 5" />
				<path d="M3 13l5-5 5 5" />
			</svg>
		</button>
	</div>
```

- [ ] **Step 2: Remove the toolbar ref button** — delete the `#control-legend` button line in `index.html` (~line 324).

- [ ] **Step 3: Wire the dispatch in `src/index.mjs`** — replace the `case 'control-legend': case 'legend-handle': legend.toggle(); break;` block (~lines 185-188) with:

```js
			case 'fab-reference':
				legend.toggle();
				break;
			case 'fab-scroll-top': {
				const scroller = document.getElementById('container-scroll');
				if(scroller) scroller.scrollTo({ top: 0, behavior: 'smooth' });
				break;
			}
			case 'fab-collapse-all':
				document.querySelectorAll('details.library-content[open]')
					.forEach(d => { d.open = false; });
				break;
```

- [ ] **Step 4: Style in `style.css`** — insert before the `#legend-panel` block (~line 1956):

```css
/* Floating library shortcuts — reference, scroll-top, collapse-all. */
#library-fabs {
	position: fixed;
	right: 28px;
	bottom: 24px;
	display: flex;
	flex-direction: column;
	gap: 10px;
	z-index: 90;
}
.library-fab {
	width: 40px;
	height: 40px;
	border-radius: 50%;
	border: 1px solid var(--ctrl-btn-border);
	background: rgba(255, 255, 255, 0.06);
	color: var(--ctrl-btn-color);
	cursor: pointer;
	display: flex;
	align-items: center;
	justify-content: center;
	padding: 0;
}
.library-fab svg {
	width: 18px;
	height: 18px;
	fill: none;
	stroke: currentColor;
	stroke-width: 1.5;
	stroke-linecap: round;
	stroke-linejoin: round;
	opacity: 0.7;
	transition: opacity 120ms ease;
}
.library-fab:hover {
	background: var(--ctrl-btn-hover-bg);
	color: var(--ctrl-btn-hover-color);
}
.library-fab:hover svg { opacity: 1; }
body.compact-mode #library-fabs { display: none; }
```

- [ ] **Step 5: Verify + commit**

Run: `npm start` (clean build) && `node scripts/audit-radio.mjs` (37/0) && `node scripts/audit-library.mjs` (7/0) && `node scripts/audit-legend.mjs` (must stay green — legend content untouched) && `npx eslint src/index.mjs` — no NEW errors on touched line ranges.

Inspect (Review Focus 2): `grep -n "fab-" src/index.mjs src/legend.mjs` — FABs are referenced ONLY in the `handleEvent` dispatch; no second listener.

```bash
git add index.html src/index.mjs style.css build/
git commit -m "Add floating library shortcut buttons, remove redundant toolbar ref button"
```

(User visual check for this task folds into the final one.)

---

### Task 2: Legend panel fully-hidden collapse

**Files:**
- Modify: `index.html` (remove `legend-handle-label` span ~line 567)
- Modify: `style.css` (`#legend-panel` block ~lines 1956-2018)
- Rebuild: `build/` (bundle unchanged by CSS, but bump cache-buster to `2026120502` was Task 1's; style.css loads with its own `?version=` — bump all refs once in Task 1)

**Interfaces:**
- Consumes: nothing new; `is-collapsed` class contract unchanged (`legend.open()/close()` untouched).

- [ ] **Step 1: Remove the handle label** — delete `<span class="legend-handle-label">reference</span>` from the handle button in `index.html`.

- [ ] **Step 2: Rework the collapsed CSS in `style.css`**:

  - `#legend-panel`: replace `transition: width 160ms ease;` with `transition: transform 160ms ease, visibility 0s linear 160ms;`
  - Replace `#legend-panel.is-collapsed { width: 22px; max-width: 22px; }` with `#legend-panel.is-collapsed { transform: translateX(100%); visibility: hidden; }`
  - Add `#legend-panel:not(.is-collapsed) { transition: transform 160ms ease, visibility 0s; }` (visibility restores immediately on open)
  - Delete the `.legend-handle-label` rule block.
  - Keep the chevron rotation rules and the 22px handle strip (it's the collapse control inside the open panel now).

- [ ] **Step 3: Verify + commit**

Run: all three audits green (CSS/HTML-only change — no rebuild needed, `build/` untouched).

```bash
git add index.html style.css
git commit -m "Collapse reference panel fully off-screen; chevron-only handle"
```

- [ ] **Step 4: User visual check** (human, local preview server, hard-reload)

  1. Collapsed: no strip at the right edge — library scrollbar fully visible
  2. Floating stack bottom-right: three circles, semi-transparent, don't cover the scrollbar
  3. Document button opens the reference panel; chevron on the panel's left edge collapses it fully (no strip returns)
  4. Panel resizer drag still works; width persists across reload
  5. ↑ scrolls the library smoothly to top; double-chevron collapses all open sections (Favorites included)
  6. Toolbar no longer has the "ref" button; 🔀 🧑‍🍳 ⭐🔒 ⚙️ unchanged
  7. Compact mode hides the floating stack
