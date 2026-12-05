# Track-type filter for shuffle — short design (2026-12-05)

## Intent

Let users choose which track types the radio shuffle plays: Bytebeat,
Signed Bytebeat, Floatbeat, Funcbeat. Default: **Bytebeat only** — zero
behavior change for existing users.

## Why

The radio currently shuffles across every discovered track regardless of
type. Floatbeat/Funcbeat tracks sound very different; users want to
listen to (or curate) per type.

## Approaches considered

1. **Auto-load enabled library sections on boot** (CHOSEN) — enabling
   Floatbeat loads the Floatbeat section at startup, reusing the exact
   auto-load path Classic already uses (`index.mjs` ~line 408). The
   universe only contains tracks from rendered library sections, so
   without this, enabling a type would filter over tracks the user has
   never discovered and "nothing happens."
2. Seed the universe straight from `data/library/*.gz` without rendering
   DOM sections — cleaner pool but a brand-new code path bypassing the
   existing discovery/chip mechanism. Rejected: bigger change, more risk.
3. Filter only discovered tracks — simplest, but "I enabled Floatbeat
   and nothing happened" is a bad first experience. Rejected.

Note: Signed Bytebeat has no dedicated library section (the 3 known
signed tracks live in Classic, which always auto-loads), so enabling it
filters among already-discovered tracks.

## Design

- **`src/radio.mjs`** (DOM-free, audit-importable):
  - New persisted state, separate `coderadio.types` storage key (keeps
    the strictly-boolean `coderadio.modes` object clean):
    `this.types = { 'Bytebeat': true, 'Signed Bytebeat': false,
    'Floatbeat': false, 'Funcbeat': false }`.
  - `setTypeEnabled(type, on)` / `isTypeEnabled(type)`; unknown type
    names ignored. Persisted on change.
  - `_buildShuffleQueue` filters its pool by `isTypeEnabled(track.mode)`.
    Track.mode defaults to 'Bytebeat' upstream, so untyped tracks count
    as Bytebeat.
  - Any type toggle while shuffle is ON triggers a queue rebuild (same
    `needsRebuild` pattern as curate/lock-favorites). Shuffle position
    resets — accepted, matches the existing lock-favorites flip.
- **`index.html`** — new "Track types" section in the ⚙️ settings modal,
  using the existing `.coderadio-setting` switch-checkbox pattern: 4
  checkboxes, Bytebeat pre-checked.
- **`src/index.mjs`** — checkbox change events → `radio.setTypeEnabled`;
  boot auto-loads `#library-floatbeat`, `#library-floatbeat-big`,
  `#library-funcbeat` headers for enabled types, after the Classic
  auto-load, before `restoreLastTrack()`.

## Behavior rules

- Filter applies to the **shuffle queue only**. Sequential Next/Prev and
  manually clicking a track in a library are unaffected.
- Lock-favorites composes: with ⭐🔒 ON, the shuffle pool is favorites ∩
  enabled types.
- The currently playing track always finishes; a disabled type only
  stops future shuffle picks.
- **All-4-unchecked is prevented:** unchecking the last enabled checkbox
  snaps back on and shows a brief inline hint ("At least one type must
  stay enabled"). An empty pool is technically handled by existing
  empty-pool code, but a silently silent radio reads as broken — so it
  is not a valid configuration. (Builder's call, correctable.)
- Legacy persisted `coderadio.types` missing fields → defaults filled in
  (missing key = default value for that type).

## Non-goals

- No effect on sequential mode, manual selection, or the editor.
- No changes to ratings/favorites semantics (👍 3× weighting and 👎
  exclusion keep working inside the type-filtered pool).
- No per-type volume/mix, no type shown in Now Playing (already shown
  via track.mode).
