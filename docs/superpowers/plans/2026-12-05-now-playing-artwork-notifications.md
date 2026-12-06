# Now-Playing Artwork + Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A reusable track-card rasterizer (`renderTrackCard`) feeds `mediaSession.metadata.artwork` (desktop media cards show a real card image) and an opt-in "Notify on track change" setting posts 5-second OS toasts per track.

**Architecture:** New DOM-free-ish module `src/track-card.mjs` exports `buildTrackCardMarkup(track, opts)` (pure: markup string with inline styles — Node-auditable) and `renderTrackCard(track, opts)` (async: wraps the markup in SVG foreignObject, rasterizes to 512×512, returns a data URL or `null` on any failure). `src/index.mjs` consumes both: `_updateMediaMetadata` re-sets metadata with artwork when the render lands (stale-guard), and the notifications setting fires tagged, silent, auto-closing toasts on `current` events under the play path.

**Tech Stack:** Vanilla ES modules, SVG foreignObject rasterization, rollup bundle, Node audit harness pattern.

**Spec:** `docs/superpowers/specs/2026-12-05-now-playing-artwork-notifications-design.md` — the plan argues from it; executors read both.

## Global Constraints

- All track-derived text (title, author, description) is UNTRUSTED — escaped before any markup interpolation.
- Card render failure resolves `null`; callers skip silently — never breaks playback or metadata.
- Notifications default OFF; permission denied → toggle snaps back; `tag: 'coderadio-now-playing'`, `silent: true`, `close()` after 5000 ms.
- Notification fires only on `current` events that arrive while `isPlaying` under the play path — never on boot restore.
- Lint: tabs, max-len 110, no dangling commas, `arrow-parens: as-needed`, single quotes. Pre-existing debt out of scope — touched lines clean.
- Commit `src/` + rebuilt `build/` together; bump asset cache-buster when `build/` changes (currently `2026120504` → bump to `2026120505`).

## Review Focus

1. **Escaping** — a track title containing `<`, `>`, quotes must not break the SVG/foreignObject or inject markup. Pinned: Task 1 tests (escape round-trip).
2. **Truncation** — long titles/code/description clip deterministically (title ≤ 80 chars, code ≤ 60, description ≤ 120) with ellipsis. Pinned: Task 1 tests.
3. **Stale async swap** — track changes quickly; an artwork render for track A resolving after track B is current must be discarded. Pinned: Task 2 stale-guard code + Task 1 purity (render takes the track, no globals).
4. **Permission denial UX** — denied permission must not leave the toggle on. Pinned: Task 2 wiring (snap-back mirrors the track-type guard).
5. **Notification only under play** — boot restore sets current without playing; no toast. Pinned: Task 2 wiring fires only where `isPlaying` is true on a 'current' event.

---

### Task 1: `track-card.mjs` — markup builder + rasterizer + audit

**Files:**
- Create: `src/track-card.mjs`
- Create: `scripts/audit-track-card.mjs`

**Interfaces:**
- Consumes: track object shape `{ name?, description?, code?, author?, mode?, sampleRate? }` plus `opts = { favorite, rating }` (booleans/'up'/'down'/'null' rating).
- Produces:
  - `buildTrackCardMarkup(track, opts) → string` — pure, Node-safe, inline-styled markup (no external CSS). Theme colors passed via `opts.colors = { bg, fg, accent, muted }`.
  - `renderTrackCard(track, opts) → Promise<string|null>` — browser-only; resolves `null` on any error.

- [ ] **Step 1: Write the failing test** — `scripts/audit-track-card.mjs` modeled on `scripts/audit-highlighter.mjs`. Import both exports via `await import`. Tests:
  - escapes: track with `<script>` in name, quotes in author → output contains `&lt;` entities / no raw `<script>`; markup still parses as balanced HTML (spot-check)
  - truncation: 200-char name → ≤ 80 chars + `…` in output; long code → ≤ 60 + `…`
  - fallback order: no name → uses description; no name/description → uses code; empty track → 'bytebeat'
  - rating chips: `opts.favorite` → output contains ⭐; `rating: 'up'` → 👍 present; `rating: null` → neither
  - colors: markup references `opts.colors.bg`/`fg` values verbatim (inline styles)

- [ ] **Step 2: Run to verify RED**

Run: `node scripts/audit-track-card.mjs`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Implement `src/track-card.mjs`** — `escapeHTML` (small local copy — library.mjs's is a class method, not exported), `truncate(s, n)`, `buildTrackCardMarkup` (template literal, inline `style=` attributes only), `renderTrackCard` (build markup → `new Blob([svg], { type: 'image/svg+xml' })` → `URL.createObjectURL` → `Image` → 512×512 canvas fill bg + drawImage centered → `toDataURL` → revoke URL; try/catch → `null`).

- [ ] **Step 4: Run to verify GREEN**

Run: `node scripts/audit-track-card.mjs && node scripts/audit-radio.mjs`
Expected: all pass; radio 37/0.

- [ ] **Step 5: Lint + commit**

Run: `npx eslint src/track-card.mjs scripts/audit-track-card.mjs` — new file clean (both files are new — zero pre-existing debt allowed here).

```bash
git add src/track-card.mjs scripts/audit-track-card.mjs
git commit -m "Add track-card rasterizer with Node audit"
```

---

### Task 2: Artwork wiring + notify setting

**Files:**
- Modify: `src/index.mjs` (`_updateMediaMetadata` ~1137; `_setupSettingsModal` wiring; play path)
- Modify: `index.html` (settings card after the track-types card)
- Modify: `style.css` (nothing expected — reuses `.coderadio-setting` switch pattern)
- Rebuild: `build/`; bump cache-buster to `2026120505`

**Interfaces:**
- Consumes: `renderTrackCard` (Task 1), `radio.subscribe` events, `this.isPlaying`.

- [ ] **Step 1: Artwork in `_updateMediaMetadata`** — after the existing `metadata = new MediaMetadata(...)`:
  - capture `const t = radio.currentTrack` (already in scope)
  - `renderTrackCard(t, { favorite, rating, colors })` — colors from `getComputedStyle(document.body)` resolved values for the theme vars the card needs (bg, fg, accent, muted — resolve once per call; cheap)
  - on resolve: if `radio.currentTrack === t` and dataURL non-null, re-set `navigator.mediaSession.metadata` with the same fields + `artwork: [{ src: dataURL, sizes: '512x512', type: 'image/png' }]`
  - wrap in try/catch; artwork is best-effort

- [ ] **Step 2: Settings card in `index.html`** — switch card after the track-types card:
  title "Notify on track change", desc per spec. id `setting-notify-track-change`, NOT checked by default.

- [ ] **Step 3: Wire the setting** — in `_setupSettingsModal`:
  - restore from `coderadio.notifyTrackChange` into checkbox state (default off; do NOT auto-grant — set state without requesting permission until user interacts)
  - change listener: if turning ON and `Notification.permission === 'default'` → `Notification.requestPermission().then(p => { if(p !== 'granted') { snap checkbox back; show hint } })`; if 'denied' → snap back + hint "Notifications blocked in browser settings"
  - only when granted: persist '1'/'0'

- [ ] **Step 4: Fire the notification** — in the existing `radio.subscribe` 'current' handler (the one near `setupMediaSession`, which already updates metadata): if `this.isPlaying` and setting on and `'Notification' in window` and `Notification.permission === 'granted'` → build title/body identical to `_updateMediaMetadata`'s fallbacks, use the last rendered card dataURL as `icon` (cache it on `this._lastCardUrl`), `tag: 'coderadio-now-playing'`, `silent: true`, `setTimeout(() => n.close(), 5000)` (store handle, clear previous timeout — never stack close timers).
  Boot-restore path: fires only when `isPlaying` is true — boot restore isn't, so no toast (Review Focus 5 by construction).

- [ ] **Step 5: Verify + commit**

Run: `npm start` (clean build) && all five audits green (radio 37/0, library 7/0, legend 62/0, highlighter 8/0, track-card all-pass) && `npx eslint src/index.mjs src/track-card.mjs` — no NEW errors on touched ranges.

```bash
git add src/index.mjs index.html build/
git commit -m "Add media-session artwork and opt-in track-change notifications"
```

- [ ] **Step 6: User visual check** (human, Chrome/macOS, hard-reload)

  1. Play a track → Chrome toolbar media button → card shows the rendered track card artwork (title/author/chips visible)
  2. Next track → artwork swaps to the new card
  3. ⚙️ → enable "Notify on track change" → permission prompt appears; allow
  4. Background the browser, let the radio advance → toast appears in Notification Center with the card icon, disappears after ~5 s; consecutive tracks replace, never stack
  5. Deny permission in a fresh profile → toggle snaps back with hint
