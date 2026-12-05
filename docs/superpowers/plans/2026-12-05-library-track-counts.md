# Library Section Track Counts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each collapsible library section's header shows its track count once the section has loaded ("Classic – … · 298 tracks").

**Architecture:** A pure exported `countLibraryTracks(libArr)` helper in `library.mjs` (recursive leaf-song count) is called from `onclickLibraryHeader` after the library array parses; the count is injected into the header summary as a styled span. Sections not yet opened show no count (data lazy-loads — deliberate).

**Tech Stack:** Vanilla ES modules, pako (already a dependency), rollup bundle, Node audit harness pattern (like `scripts/audit-radio.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-05-library-track-counts-design.md` — the plan argues from it; executors read both.

## Global Constraints

- `countLibraryTracks` must be DOM-free and importable under Node (project convention for auditable logic).
- Scope: sections loaded via `onclickLibraryHeader` (Classic, JS-256, JS-1k, JS-big, Floatbeat, Floatbeat-big, Funcbeat, Recent). NOT per-author "N more bytebeats" toggles; NOT Info; Favorites already counts itself.
- Injection is idempotent — no duplicate count spans on re-invocation (`onclickLibraryHeader` early-returns for loaded sections, but the guard is cheap insurance).
- Lint: tabs, max-len 110, no dangling commas, `arrow-parens: as-needed`, single quotes. Pre-existing repo lint debt is OUT of scope — only touched lines clean.
- Commit `src/` and rebuilt `build/` together; never hand-edit `build/`. `npm start` rebuilds.

## Review Focus

1. **Count correctness on the real corpus** — author blocks carry `songs`; nested `songs` (medleys) must count leaves, not blocks. Pinned: Task 1 tests (flat + nested synthetic data).
2. **Degenerate library data** — empty array, author block with no `songs`, missing/`null` fields → count 0, no crash. Pinned: Task 1 tests.
3. **Header already showing a count** — injection must never duplicate the span. Pinned: Task 2 code guard + user visual check (open/close section repeatedly).
4. **Section load failure** — fetch error path (`onclickLibraryHeader` early-returns on non-200) must not inject a count. Pinned: Task 2 Step 3 (injection placed after successful parse only) + user visual check.
5. **Recent section counts author blocks' songs, not author count** — e.g. recent.gz = 188 tracks across many authors. Pinned: Task 1 test with multi-author synthetic data.

---

### Task 1: `countLibraryTracks` helper + audit script

**Files:**
- Modify: `src/library.mjs` (add export near the top, after imports)
- Create: `scripts/audit-library.mjs`

**Interfaces:**
- Consumes: nothing (pure function over the parsed library array).
- Produces: `countLibraryTracks(libArr) → number` — Task 2 calls this with the parsed `.gz` array.

- [ ] **Step 1: Write the failing test** — create `scripts/audit-library.mjs` modeled on `scripts/audit-radio.mjs` (same tiny pass/fail framework, no localStorage stub needed). Import: `const { countLibraryTracks } = await import(<resolve ../src/library.mjs>)`. Tests:
  - flat author blocks: `[{ songs: [s, s, s] }, { songs: [s] }]` → 4
  - nested songs count leaves: `[{ songs: [{ songs: [s, s] }, s] }]` → 3
  - multi-author: `[{ songs: [s, s] }, { songs: [s, s, s] }]` → 5
  - degenerate: `[]` → 0; `[{}]` → 0; `[{ songs: [] }]` → 0; `[null]` → 0 (no crash)
  - where `s` = a minimal track object `{ hash: 'x', code: 't' }`

- [ ] **Step 2: Run to verify RED**

Run: `node scripts/audit-library.mjs`
Expected: FAIL — `countLibraryTracks` is not exported (import destructures undefined → TypeError).

- [ ] **Step 3: Implement** in `src/library.mjs`: export `function countLibraryTracks(libArr)` — recursive: for each element, if it has a `songs` array sum `countLibraryTracks`-style over it, else count 1; skip null/undefined elements.

- [ ] **Step 4: Run to verify GREEN**

Run: `node scripts/audit-library.mjs && node scripts/audit-radio.mjs`
Expected: library audit all-pass; radio audit still pass: 37 fail: 0.

- [ ] **Step 5: Lint + commit**

Run: `npx eslint src/library.mjs scripts/audit-library.mjs` — new lines clean (library.mjs has pre-existing debt; only the added function must be clean).

```bash
git add src/library.mjs scripts/audit-library.mjs
git commit -m "Add pure library track-count helper with Node audit"
```

---

### Task 2: Header injection + CSS + bundle rebuild

**Files:**
- Modify: `src/library.mjs:~229-237` (`onclickLibraryHeader`, after the array parses)
- Modify: `style.css` (near the `.library-header` rules)
- Rebuild: `build/` via `npm start`

**Interfaces:**
- Consumes: `countLibraryTracks(libArr)` (Task 1).

- [ ] **Step 1: Inject the count in `onclickLibraryHeader`** — after `const libArr = JSON.parse(ungzip(...))` succeeds and before/after the `insertAdjacentHTML` render, append to `headerElem`:

```js
const countElem = headerElem.querySelector('.library-track-count');
if(!countElem) {
	headerElem.insertAdjacentHTML('beforeend',
		` <span class="library-track-count">&middot; ${ countLibraryTracks(libArr) } tracks</span>`);
}
```

Placement rule: only on the success path (after the status check, after the parse) so a failed load never shows a count.

- [ ] **Step 2: Style in `style.css`** — `.library-track-count`: muted color consistent with the header description text, slightly smaller font-size than the summary text, `white-space: nowrap`. Match the visual weight of `.code-info` tags.

- [ ] **Step 3: Verify build + audits + lint**

Run: `npm start` (clean build) && `node scripts/audit-library.mjs` (all pass) && `node scripts/audit-radio.mjs` (37/0) && `npx eslint src/library.mjs` — no NEW errors on touched lines.

- [ ] **Step 4: Commit**

```bash
git add src/library.mjs style.css build/
git commit -m "Show track counts in library section headers after load"
```

- [ ] **Step 5: User visual check** (human, at the local preview server)

  1. Open the Classic section → header gains "· 298 tracks" (298 = current classic.gz count; Floatbeat 260, Funcbeat 85, JS-256 465, Recent 188 are known-good references)
  2. Collapse and re-expand Classic → count does not duplicate
  3. Unopened sections show no count
  4. Counts render inline without breaking the header layout
