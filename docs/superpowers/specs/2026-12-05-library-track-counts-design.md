# Library section track counts — short design (2026-12-05)

## Intent

Show how many tracks each collapsible library section contains, in its
header — e.g. "Classic – C-compatible Bytebeat, one variable (t) · 298
tracks".

## Approach (picked after options were laid out)

Counts appear **when a section first loads**. `onclickLibraryHeader`
already fetches and parses the whole library array, so the count is free
at that point. Unopened sections show no count — the number genuinely
isn't known without fetching (~770 KB total across all `.gz` files was
rejected as boot cost; baked-in static counts rejected as brittle).

## Design

- `src/library.mjs`:
  - New exported pure helper `countLibraryTracks(libArr)` — recursive
    leaf-song count (author blocks carry `songs`; count anything without
    its own `songs` as one track). DOM-free so a Node audit can import it.
  - In `onclickLibraryHeader`, after the array parses, append
    `<span class="library-track-count">N tracks</span>` to the header
    summary. Idempotent: skip if the span already exists.
- `style.css`: `.library-track-count` — muted color, slightly smaller
  than the header description, single line.
- Scope: every section loaded through `onclickLibraryHeader` — the 8
  main sections incl. Recent. NOT the per-author "N more bytebeats"
  toggles inside sections. Favorites already shows its count.

## Non-goals

- No boot-time fetching for unopened sections.
- No changes to lazy-loading behavior itself.
- No count on the Info section (not a track list).
