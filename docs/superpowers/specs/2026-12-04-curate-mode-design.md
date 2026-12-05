# Curate mode — even shuffle toggle (short design)

Date: 2026-12-04
Status: approved

## Intent & why

Shuffle currently weights 👍 tracks 3× (Trello #36 spec). Once a user has
curated favorites, they dominate shuffle and it stops feeling like a shuffle
of the whole library. This adds an opt-in "Curate mode": when ON, the 3×
weighting is disabled and every track in the active pool plays evenly.

The toggle is a **toolbar button**, not a settings-modal switch — the user
wants the mode visible at a glance so they remember they're in it.

## Goals

- Toggle that disables the 3× 👍 weighting → every track equal chance per cycle.
- Visible toolbar button with `.is-active` state and a dynamic tooltip.
- Persisted per device via `coderadio.modes`; survives reload.
- Immediate effect: toggling rebuilds the running shuffle queue.

## Non-goals

- No change to sequential mode, lock-favorites, or 👎 exclusion.
- No reshuffle-at-cycle-end change (separate concern, probed separately).
- No settings-modal entry.

## Approaches considered

1. **Settings-modal switch** (original idea) — rejected: user wants a visible
   reminder in the toolbar.
2. **Toolbar button + field in `coderadio.modes`** (chosen) — follows the
   existing shuffle/lock-favorites pattern end to end: button → `setMode` →
   `needsRebuild` → queue rebuild → persistence → `_syncRadioToolbar` mirror.
3. **Separate localStorage key** (like `coderadio.oneTouchNext`) — rejected:
   this is radio queue logic; `radio.modes` already has defensive loading and
   keeps the behavior headless-testable by the audits.

## Design

- `src/radio.mjs`
  - `modes` gains `curate: false` (default OFF = today's weighted behavior).
  - `_buildShuffleQueue` weight: `curate ? 1 : (up ? SHUFFLE_WEIGHT_UP : 1)`.
  - `setMode('curate', ...)` triggers an immediate shuffle-queue rebuild
    (extend `needsRebuild`).
  - `_loadModes` / `_saveModes` carry the field (defensive `!!`).
- `index.html`
  - New button `#control-curate` (🧑‍🍳) after `#control-shuffle`.
- `src/index.mjs`
  - Click case → `radio.toggleMode('curate')`.
  - `_syncRadioToolbar` mirrors `.is-active` and swaps the tooltip:
    ON → "Curate mode — even shuffle";
    OFF → "Curate mode — 👍 tracks play 3×".
  - Help (❓) button reference gains a row.
- `scripts/audit-radio.mjs`
  - New tests: curate ON → 👍 plays 1× (uniform); toggling curate rebuilds
    the queue; mode survives persistence round-trip.
  - Existing 3× test unchanged (default OFF).

## Deferred minors (from final review 2026-12-05)

- 🔀 tooltip said "weighted-random next" unconditionally — FIXED in 689d32f
  (tooltip now "Shuffle", help row neutralized).
- `apply()` could return the element to drop a duplicate `getElementById` —
  FIXED in 689d32f.
- Remaining follow-ups: dynamic 🔀 tooltip that reflects curate state
  (dropped in favor of neutral wording); accessibility pass on the toolbar
  (`aria-pressed`/`aria-label`, whole toolbar lacks them); curate flip while
  👍'ing mid-session still doesn't re-weight a running queue (pre-existing).

## Builder's calls (correctable)

- Emoji: 🧑‍🍳 (gender-neutral cook; swap to 👨‍🍳 if it renders poorly).
- Tooltip wording as above.
- Button placement: between 🔀 (shuffle) and ⭐🔒 (lock favorites).
- Note: touches `src/index.mjs`, which the lab-first rule freezes — the
  user's explicit feature request overrides it; change kept minimal.
